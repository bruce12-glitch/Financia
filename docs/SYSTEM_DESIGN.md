# Financia System Design Blueprint & Agent Implementation Contract

> **Design Goal:** MNC-grade reliability, concurrency isolation, security, and horizontal-scale readiness at **minimal server cost** (\$7–\$18/mo at launch, scaling cleanly to 50k+ MAU without rewriting core logic).
> **Baseline Audited:** Commit `54157cb` (`main`), Node `v24.19.0`, Express 4, React 19, SQLite (`better-sqlite3` WAL + 5.16 GiB / 37.8M-row `amfi_nav_master.db`), Firebase Auth/Firestore.

---

## 1. Master Target Architecture (Modular Monolith + Edge CDN + Bulkheads)

Instead of paying for Kubernetes or microservices before traffic justifies it, Financia uses a **strictly layered Modular Monolith** fronted by **Cloudflare Free CDN**, with **in-process bulkhead isolation** (`worker_threads`, async semaphores, SWR coalescing) and **clean port interfaces** so Redis/Postgres swap in cleanly via env config at Tier 2.

```mermaid
flowchart TD
  Users["Users (Web / Mobile Browsers)"]
  CF["Cloudflare Free Edge (DNS, TLS, WAF, DDoS, CDN Cache)"]
  Pages["Static SPA Assets (dist/ with immutable hashes)"]

  Users --> CF
  CF -->|"HTML / JS / CSS / Media"| Pages
  CF -->|"GET /api/v1/*, /api/nav-master/*, /api/markets/*"| EdgeRule["Edge Cache (s-maxage + SWR + ETag)"]
  CF -->|"Auth / Mutations / AI / CAS PDF"| API

  subgraph Host["Single App Host (Tier 1: 2 vCPU / 4 GB RAM)"]
    API["Express API Gateway (Trust Proxy, Helmet/CSP, CORS, Request ID)"]
    RL["RateLimitPort (Memory Tier 1 -> Redis Tier 2)"]
    Auth["Auth Module (HMAC JWT + Async scrypt Semaphore max=4)"]
    Cache["CachePort (L1 LRU + Single-Flight Coalescing -> Redis L2 Tier 2)"]

    subgraph Bulkheads["Isolated Execution Pools (Zero Event-Loop Blocking)"]
      NavWorker["NAV Read Pool (worker_threads, readonly, mmap)"]
      CpuWorker["Heavy CPU Pool (max=2 workers: CAS PDF, gunzip, X-Ray)"]
      Jobs["In-Process Scheduler (Daily AMFI Sync, WAL Check, Backup)"]
    end

    subgraph Data["Tiered Local Persistence"]
      NavDB["amfi_nav_master_v2.db (Normalized, WITHOUT ROWID, ~1.1 GB)"]
      CatDB["financia_terminal_catalog.sqlite (WAL + FTS5 + busy_timeout)"]
      WsDB["user_workspace.db (WAL + Litestream -> R2 Backups)"]
    end

    API --> RL
    RL --> Auth
    RL --> Cache
    Cache --> NavWorker
    API --> CpuWorker
    API -->|"WorkspaceRepoPort"| WsDB
    Auth -->|"WorkspaceRepoPort"| WsDB
    NavWorker --> NavDB
    NavWorker --> CatDB
    CpuWorker -->|"ISIN enrich (ro)"| CatDB
    Jobs -->|"Atomic temp build + rename"| NavDB
    Jobs --> CatDB
    Jobs --> WsDB
  end

  EdgeRule -->|"Cache MISS / Revalidate (5-15% traffic)"| API
  Cache -->|"Circuit Breaker + Token Bucket"| Upstreams["External APIs (AMFI, mfapi, Binance, Finnhub, FMP, Gemini)"]
  Jobs -->|"Continuous WAL Stream / Daily Snapshot"| R2["Cloudflare R2 Object Storage (Free 10 GB)"]
  Users -->|"Google OAuth / Optional Sync"| Firebase["Firebase Auth + Firestore (Hardened Rules)"]
  API --> Obs["Structured JSON Logs + /api/health + /api/metrics + Sentry"]
```

---

## 2. Verified Current Bottlenecks (Audit of Commit `54157cb`)

Every design item fixes a real bottleneck found directly in the codebase:

| # | Area | Exact Location | Current Flaw | Impact Under Concurrent Users |
|---|---|---|---|---|
| 1 | Password hashing | `backend/services/authService.ts:40,65,76,87` | `crypto.scryptSync(..., { N: 32768, r: 8, p: 2, maxmem: 64MB })` | **10 concurrent logins stall the single Node event loop for 1–3s** and spike ~320 MB RAM. |
| 2 | Gzip sync | `backend/catalog/syncService.ts:198` | `zlib.gunzipSync` on main thread | Freezes all active HTTP requests during catalog sync decompression. |
| 3 | CAS PDF parsing | `backend/routes/casParserRoutes.ts:44` & `casPdfParser.ts` | RAM-only `idempotencyCache` (`Map`, 500 full parsed results) + PDF parsing on main thread | Wastes RAM, loses idempotency on restart, stalls API under concurrent 10 MB uploads. `UserWorkspaceDb` already has `idempotency_keys`. |
| 4 | 5.16 GiB NAV DB | `backend/services/navDatabaseService.ts:314,525-735` | Opened read-write (no `readonly: true`, no `mmap_size`/`cache_size`); single-col `idx_nav_scheme(scheme_code)` only; repeats `scheme_name`/`isin`/`source` strings on 37.8M rows | Temp B-tree sort + full scheme history loaded into Node heap even for `page_size=30`; 5.16 GiB wastes disk/RAM/cloud volume cost. |
| 5 | Uncached NAV API | `backend/routes/stocksRoutes.ts:866-876` | `/mfnav/nav/:codeOrIsin` bypasses `marketApiGateway` and sets no `ETag` or `Cache-Control` | Every concurrent user hitting the same fund chart re-reads SQLite synchronously. |
| 6 | Catalog lock safety | `backend/catalog/database.ts:147` | Sets `journal_mode = WAL` and `synchronous = NORMAL` without `busy_timeout = 5000` | Concurrent sync write + reader throws immediate `SQLITE_BUSY` errors. |
| 7 | Frontend dedup | `frontend/main.tsx` vs `frontend/lib/queryClient.ts` | `@tanstack/react-query` is configured, and `VirtualizedScreenerPanel.tsx:91,103` calls `useQueryClient()` / `useQuery()`, **but `<QueryClientProvider>` is never mounted in `main.tsx`** | `VirtualizedScreenerPanel` throws when mounted; 20+ widgets send duplicate raw `fetch()` calls with zero client caching. |
| 8 | Client polling | `App.tsx:660`, `EarningsCalendarTab.tsx:71`, `SectorHeatmap.tsx:91` | Independent `setInterval` timers across tabs | Multiplies unnecessary traffic when idle/hidden or across many tabs. |
| 9 | Single-node state | `securityMiddleware.ts:127`, `apiGatewayCache.ts:57` | Hard-coupled in-memory `Map` rate limits and L1 cache | Cannot run >1 API instance without split-brain rate limits & cache misses. |
| 10 | Missing edge caching | `backend/app.ts` / API routers | Public daily/immutable JSON endpoints lack `Cache-Control: public, s-maxage=..., stale-while-revalidate=...` and `ETag` | 100% of read load hits origin Node server instead of being absorbed at CDN edge. |

---

## 3. Core Data Flows & Storage Architecture

### 3.1 Hot Public Read Path (Target: `< 20ms` p95, 85–95% Edge Offload)

```mermaid
sequenceDiagram
  participant B as Browser (QueryClient)
  participant CF as Cloudflare Edge CDN
  participant API as Express + CachePort
  participant W as Readonly NAV Worker
  participant DB as nav_master_v2.db

  B->>CF: GET /api/v1/nav/history/122639?page=1&page_size=30
  alt Edge Cache HIT (within s-maxage)
    CF-->>B: 200 JSON (or 304 ETag) in ~15ms
  else Edge MISS / SWR Revalidate
    CF->>API: Forward request
    API->>API: Check L1 LRU (soft/hard TTL)
    alt L1 HIT
      API-->>CF: 200 JSON + ETag + s-maxage=300, swr=86400
    else L1 MISS (Single-Flight Coalescing)
      API->>W: Query (deduped for N concurrent callers)
      W->>DB: Index-only range scan on (scheme_code, date DESC) LIMIT 30 OFFSET 0
      DB-->>W: 30 rows (~2ms, mmap)
      W-->>API: JSON payload
      API->>API: Populate L1 Cache
      API-->>CF: 200 JSON + ETag + Cache-Control
    end
    CF-->>B: Cached response (subsequent users never hit Node)
  end
```

### 3.2 Heavy CPU / Auth / CAS Isolation Path (Zero Event-Loop Stall)

```mermaid
sequenceDiagram
  participant B as Authenticated Client
  participant API as Express API Thread
  participant Sem as Semaphore (scrypt=4 / pdf=2)
  participant Ws as user_workspace.db
  participant Pdf as CPU Worker Pool (worker_threads)

  B->>API: POST /api/portfolio/cas/parse-pdf (Bearer + Idempotency-Key)
  API->>API: Verify JWT + Multer memory limit (10 MB)
  API->>Ws: Lookup idempotency_keys(userId, scope, key)
  alt Replay Match (same SHA-256)
    Ws-->>API: Cached status + masked JSON
    API-->>B: 200 Idempotent Replay (zero PDF re-parse)
  else Payload Hash Mismatch
    API-->>B: 422 IDEMPOTENCY_CONFLICT
  else New Upload
    API->>Sem: Acquire slot (queue cap 8, else 503 Retry-After: 5)
    Sem->>Pdf: Post ArrayBuffer (transferable zero-copy)
    Pdf->>Pdf: Extract, mask PII, Decimal.js reconcile
    Pdf-->>API: CasParseResult (buffer zeroed)
    API->>Ws: Persist idempotency_keys (24h TTL)
    API-->>B: 200 JSON (Cache-Control: no-store)
  end
```

### 3.3 Normalized AMFI Schema (`5.16 GiB` → `~1.0–1.4 GiB`, No Temp Sort)

Eliminating repeated `scheme_name`, `isin`, and `source` strings across 37.8M rows and adopting a `WITHOUT ROWID` clustered primary key cuts disk/volume cost by ~75% and makes daily range queries pure sequential page reads:

```mermaid
erDiagram
  SCHEMES ||--o{ NAV_DAILY : "has history"
  SCHEMES {
    INTEGER scheme_code PK
    TEXT scheme_name
    TEXT isin
    TEXT source
    TEXT earliest_date
    TEXT latest_date
    INTEGER obs_count
    REAL latest_nav
  }
  NAV_DAILY {
    INTEGER scheme_code PK
    INTEGER date_ymd PK "YYYYMMDD int (4 bytes)"
    REAL nav
  }
```

> **Note:** Build `amfi_nav_master_v2.db` offline into a temp file via a standalone migration script (`backend/scripts/compactNavMasterDb.ts`), verify row counts and sample checksums against the original `nav_master`, and swap atomically via rename. Keep `navDatabaseService` supporting **both** legacy `nav_master` and normalized `schemes`+`nav_daily` via schema auto-detection so CI (`amfi_nav_dev.sql`) and unmigrated DBs never break.

---

## 4. Cost-Tiered Scaling Strategy

| Tier | Scale Target | Monthly Cost | Infra Stack | What Changes |
|---|---|---|---|---|
| **Tier 0 (Current)** | Dev / Demo | **\$0** | Local Node + SQLite + GitHub Pages | Nothing extra required |
| **Tier 1 (Launch)** | **0 → 5,000 MAU** (~50–200 req/s burst at edge) | **\$7–\$18 / mo** | **Cloudflare Free CDN** + 1 VM (`2 vCPU / 4 GB RAM`, e.g., Hetzner/DO/Lightsail) with persistent SSD + **Litestream → Cloudflare R2 (10 GB free)** + UptimeRobot free | Complete Phases 1–3 below. Zero paid Redis or RDS needed yet! |
| **Tier 2 (Growth)** | **5,000 → 50,000 MAU** | **\$30–\$90 / mo** | **2+ stateless API replicas** behind LB + Managed **PostgreSQL** (`WorkspaceRepoPort` swap) + Managed **Redis / Upstash** (`CachePort` + `RateLimitPort` swap) + Read-only normalized `nav_daily` snapshot synced from R2 via atomic symlink swap | Env-flag switch only — zero route/frontend rewrite because ports are defined in Phase 2! |
| **Tier 3 (Enterprise)** | **50,000+ MAU** | **\$150+** | Dedicated CAS worker autoscaling, Postgres read replicas, DuckDB/Parquet or TimescaleDB analytics, OpenTelemetry + Grafana/Sentry, queue broker (BullMQ/pg-boss) | Split `CpuWorker` and `Jobs` out of the Modular Monolith into separate containers. |

---

## 5. Architecture Decision Records (Summary)

### ADR-001: Modular Monolith + Edge CDN over Microservices
- **Decision:** Keep one deployable Node 24 process with strict internal module/pool boundaries, fronted by Cloudflare Free CDN.
- **Why:** Microservices add network hops, distributed transactions, container orchestration overhead, and 5–10x cloud bills for zero benefit below 50k MAU.

### ADR-002: Normalize `amfi_nav_master.db` + Atomic Read-Only Snapshot Swap
- **Decision:** Normalize 37.8M rows into `schemes` + `nav_daily` (`WITHOUT ROWID`) and open read-only with `mmap_size`, `cache_size`, and daily atomic file replacement (`write temp → verify → fs.rename`).
- **Why:** Cuts storage/IO by ~70–80%, eliminates `ORDER BY date` temp B-tree sorts, removes write-lock contention on historical NAV reads, and lets future replicas mount identical immutable snapshots from R2.

### ADR-003: Port Interfaces for Seamless SQLite→Postgres & Memory→Redis
- **Decision:** Abstract only the 3 stateful boundaries behind minimal TS interfaces: `WorkspaceRepoPort`, `CachePort`, and `RateLimitPort` (defaulting to SQLite WAL / L1 LRU / bounded memory).
- **Why:** Preserves \$0–\$18/mo Tier 1 simplicity without locking the codebase to single-node state when scaling to Tier 2 replicas.

### ADR-004: Async `scrypt` + Bounded `worker_threads` Bulkheads
- **Decision:** Replace all sync `scryptSync` and `gunzipSync` calls in request paths with async libuv/worker execution guarded by bounded concurrency semaphores (`max=4` scrypt, `max=2` CAS PDF/sync workers, `queue=8` then `429/503 Retry-After`).
- **Why:** Prevents CPU-heavy or adversarial bursts from stalling `/api/health` or triggering OOM kills on a 4 GB RAM host.

---

## 6. Agent Coding Contract (Mandatory Rules for Implementation)

Every coding agent executing changes under this design **must** enforce:
1. **Zero Main-Thread Blockers:** No `scryptSync`, `pbkdf2Sync`, `gunzipSync`, or unpaged full-table SQLite scans inside HTTP request handlers.
2. **Bounded Memory & Backpressure:** Every in-memory cache/queue/semaphore must have an explicit hard cap (`maxEntries` / `maxQueue`) and fail fast with `429` or `503` + `Retry-After` when saturated. Zero unbounded `Map` growth.
3. **Cache-Control Matrix:**
   - Immutable static assets (`/assets/*`): `public, max-age=31536000, immutable`
   - Daily/public AMFI & market reads (`/api/v1/nav/history/*`, `/api/v1/funds/*`, `/api/db/terminal/stats`): `public, max-age=60, s-maxage=300, stale-while-revalidate=86400` + weak `ETag` (`304 Not Modified`)
   - Private/user/auth/CAS/admin APIs: `no-store, max-age=0` (unchanged)
4. **SQLite Hygiene:** Every read-write DB must set `journal_mode = WAL`, `synchronous = NORMAL`, `busy_timeout = 5000`; immutable NAV DB must open `{ readonly: true, fileMustExist: true }`.
5. **No Premature Infra Dependencies:** Do **not** add Docker/Redis/Postgres/Kafka as mandatory runtime dependencies for Tier 1 (`npm test`, `npm start`, and `npm run build` must keep working locally with zero external daemons).
6. **Observability & Graceful Shutdown:** Structured JSON request logs (with `X-Request-Id`, route template, status, latency ms, **never PII or tokens**), event-loop lag metric, `SIGTERM` drain (`httpServer.close` → stop scheduler → drain worker pool → checkpoint WAL).
7. **Security & Proprietary Preservation:** Keep all existing `scrypt` v2 cost, JWT revocation, CSRF/CORS, `401` CAS auth, PAN/folio masking, `PROPRIETARY AND CONFIDENTIAL` notice, and `"private": true`.

---

## 7. Phased Implementation Blueprint & Verification Gates

### Phase 1 — Instant Concurrency & Caching Wins (Zero Infra Cost, Highest ROI)
- **Files:**
  - `backend/services/authService.ts` — convert `hashPassword`, `verifyPassword`, `runDummyPasswordCheck` to async `crypto.scrypt` wrapped in a `max=4` concurrency semaphore (`queue=16`, `503 Retry-After` when saturated); update callers in `authRoutes.ts` & tests.
  - `backend/catalog/database.ts` — add `busy_timeout = 5000` on catalog SQLite connection.
  - `backend/catalog/syncService.ts` — replace `zlib.gunzipSync` with async `zlib.gunzip` (promisified with `maxOutputLength`).
  - `backend/routes/casParserRoutes.ts` — replace in-memory `idempotencyCache` `Map` with `store.getIdempotencyRecord` / `store.saveIdempotencyRecord` (scope `'cas-parse'`, TTL 24h) so restarts keep idempotency and RAM stays flat.
  - `backend/services/navDatabaseService.ts` & `backend/routes/stocksRoutes.ts` — open external `amfi_nav_master.db` `{ readonly: true }` with `PRAGMA mmap_size = 536870912; PRAGMA cache_size = -65536; PRAGMA temp_store = MEMORY;`; paginate `getSchemeHistory()` directly in SQL (`LIMIT ? OFFSET ?` using `COUNT(*)` cached per scheme) instead of loading all 5,000 rows per request; route `/mfnav/nav/:codeOrIsin` and `/api/v1/nav/history/:code` through `marketApiGateway` + add `ETag` / `Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=86400`.
  - `frontend/main.tsx` — wrap `<App />` with `<QueryClientProvider client={financiaQueryClient}>` (fixes `VirtualizedScreenerPanel.tsx` crash & enables client-side dedup/caching); pause `setInterval` pollers when `document.hidden === true` and migrate shared API reads to `useQuery`.
- **Gate 1 Verification:** `npm run lint`, `npm run lint:rules`, `npm test` (`305+` pass), `npm run build`, plus concurrent benchmark: `20` simultaneous `/api/auth/login` + `/api/health` requests keep `/api/health` p95 `< 50ms` (no event-loop freeze).

### Phase 2 — Database Normalization & Worker Thread Bulkheads
- **Files:**
  - `backend/scripts/compactNavMasterDb.ts` `[NEW]` — offline compaction tool converting `nav_master` (5.16 GiB) → normalized `schemes` + `nav_daily` (`WITHOUT ROWID`, ~1.0–1.4 GiB) + integrity/row-count verifier.
  - `backend/services/navDatabaseService.ts` — auto-detect schema (`schemes`+`nav_daily` vs legacy `nav_master`) and expose async read helper backed by a lightweight read-only worker (`max=2` readers on Node 24 `worker_threads` or direct fast mmap index scan benchmarked against event-loop lag).
  - `backend/workers/casPdfWorker.ts` `[NEW]` + `backend/routes/casParserRoutes.ts` — offload `parseCasPdfBuffer` into a bounded `worker_threads` pool (`max=2`, `queue=8`, transferable `ArrayBuffer`, per-job timeout `15s`, zeroing buffer on completion).
  - `backend/services/ports.ts` `[NEW]` — define minimal `CachePort`, `RateLimitPort`, and `WorkspaceRepoPort` interfaces with existing in-memory/SQLite implementations wired by default.
- **Gate 2 Verification:** Compare compacted DB size & query latency (`< 5ms` p95 for `LIMIT 30`), run 5 simultaneous sample CAS PDF uploads while hitting `/api/health` (event-loop lag `< 20ms`, peak RSS `< 512 MB`).

### Phase 3 — Production Ops, Deployment & Observability
- **Files:**
  - `Dockerfile` `[NEW]` (multi-stage Node 24 Alpine/Slim image, non-root user, persistent `/data` volume, `HEALTHCHECK` on `/api/health`), `.dockerignore` `[NEW]`, `docs/CLOUDFLARE_EDGE.md` `[NEW]` (exact free-tier Cache Rule + R2 Litestream backup config).
  - `backend/middleware/observability.ts` `[NEW]` — structured JSON access log (`requestId`, `method`, `route`, `status`, `durationMs`, event-loop lag via `perf_hooks.monitorEventLoopDelay`), plus `/api/metrics` (admin/token-gated Prometheus-style or JSON snapshot).
  - `.github/workflows/ci.yml` `[NEW]` — runs `npm ci`, `npm run lint`, `npm run lint:rules`, `npm test`, and `npm run build` on every push/PR.
  - Graceful `SIGTERM` drain wiring in `backend/app.ts` closing worker pools cleanly before WAL checkpoint.
- **Gate 3 Verification:** `docker build` passes, container boots as non-root with read-only rootfs except `/data`, `/api/health` reports event-loop lag & DB metrics, CI workflow passes cleanly.

### Phase 4 — Tier 2 Scale Adapters (Implement Only When Approaching 5k+ MAU)
- Implement `RedisCacheAdapter` / `RedisRateLimitAdapter` (`CachePort`, `RateLimitPort`) and `PostgresWorkspaceRepo` (`WorkspaceRepoPort`) activated strictly via `REDIS_URL` / `DATABASE_URL` env vars.
- Add daily atomic R2 snapshot sync for `amfi_nav_master_v2.db` across stateless replicas + Sentry + email verification/reset (`Resend`/`SES`).

---

## 8. Capacity & Cost Math (Why Tier 1 Handles Real Traffic Cheaply)

Assumptions (conservative for a `2 vCPU / 4 GB RAM` VM ≈ \$12/mo + Cloudflare Free + R2 Free 10 GB):
- **Public read traffic (charts, screener, stats):** `~90%` absorbed by Cloudflare Edge (`s-maxage=300, swr=86400`), `~8%` by Node L1 LRU (`< 1ms`), `~2%` hitting normalized `nav_daily` (`~2ms` indexed range read). → Origin handles **`~100–250 req/s`** easily (~`1,000–2,500 req/s` effective with edge CDN).
- **Normalized NAV DB footprint:** `~1.0–1.4 GiB` fits largely in Linux OS page cache inside 4 GB RAM alongside Node (~350 MB baseline + ~128 MB max async `scrypt` pool + ~120 MB max CAS worker pool = **~600 MB heap/worker ceiling**, leaving **>3 GB** for OS page cache & spikes!).
- **Backup cost:** Litestream streaming `user_workspace.db` WAL to Cloudflare R2 free tier (10 GB free, zero egress) = **\$0/mo** continuous point-in-time recovery.

---

## Open Questions Before Starting Phase 1 Coding

1. **Save inside repo:** Should we check this blueprint into `docs/SYSTEM_DESIGN.md` + `docs/adr/` so future coding agents automatically read it from the repo?
2. **Start with Phase 1 now:** Want me to proceed with **Phase 1** immediately (async `scrypt`, `busy_timeout`, async `gunzip`, SQLite CAS idempotency, read-only `nav_master` SQL pagination + `ETag`/`Cache-Control`, `<QueryClientProvider>` fix, plus load benchmark verification), then review before Phase 2 DB compaction (`5.16 GiB` → `~1.1 GiB`)?
3. **Target Tier 1 Host:** Which host are you leaning toward (Hetzner / DigitalOcean / AWS Lightsail / Fly.io / Railway) so Phase 3 `Dockerfile` + Litestream config match it cleanly?
