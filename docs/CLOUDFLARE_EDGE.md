# Financia Edge & Zero/Low-Cost Deployment Runbook

Recommended Tier-1 architecture (lowest cost, high headroom, zero external daemons):

| Layer | Platform | Notes |
| --- | --- | --- |
| Static Frontend | **Cloudflare Pages** | Works with Private GitHub repos; unlimited bandwidth |
| CDN / WAF / TLS | **Cloudflare Free** | Proxies `api.<domain>` with `s-maxage=300` Cache Rule |
| API + SQLite Compute | **Oracle Cloud Always Free Ampere A1** (`2 OCPU / 12 GB RAM / 200 GB`) | ARM64 (`linux/arm64`), home region (`ap-mumbai-1` / `ap-hyderabad-1`). Fallback: any `2 vCPU / 4 GB` VPS (Hetzner/DO/Lightsail) |
| Workspace DB Backup | **Litestream → Cloudflare R2** | 10 GB free S3-compatible storage, 10s WAL sync |
| AMFI Historical DB | Local NVMe/Block Volume (`/data/amfi_nav_master_v2.db`) | Read-only normalized DB (`schemes` + `nav_daily WITHOUT ROWID`) |

## 1. Build & Run Container (ARM64 or AMD64)

```bash
docker build -t financia:latest .
docker run -d --name financia \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -v /srv/financia-data:/data \
  --env-file /etc/financia/financia.env \
  financia:latest
```

Place `amfi_nav_master_v2.db` in `/srv/financia-data/` before starting. Generate it from the legacy flat DB via:

```bash
node backend/scripts/compactNavMasterDb.ts backend/data/amfi_nav_master.db backend/data/amfi_nav_master_v2.db
```

## 2. Cloudflare Pages (Frontend)

- Connect Private GitHub repo → Build command: `npm run build` → Output directory: `dist`.
- Set build env var `VITE_FINANCIA_DB_API_URL=https://api.<your-domain>`.
- Never put backend API keys in `VITE_*` variables.

## 3. Cloudflare CDN Cache Rule (Offload Public Reads)

Create a Cache Rule in Cloudflare Dashboard (`Caching → Cache Rules`):

- **Match:** `(http.host eq "api.<your-domain>" and http.request.method eq "GET" and (starts_with(http.request.uri.path, "/api/nav-master/") or starts_with(http.request.uri.path, "/api/v1/nav/") or http.request.uri.path eq "/api/db/terminal/stats"))`
- **Action:** Eligible for cache; Edge TTL = **Respect Origin** (routes emit `Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=86400` and deterministic `ETag`s).
- **Never cache:** `/api/auth/*`, `/api/workspace/*`, `/api/portfolio/*`, `/api/security/*`, `/api/metrics`.

## 4. Litestream Continuous Backup & Restore (R2)

Start Litestream sidecar with `litestream.yml` and env vars (`LITESTREAM_R2_BUCKET`, `LITESTREAM_R2_ENDPOINT`, `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_SECRET_ACCESS_KEY`, `FINANCIA_WORKSPACE_DB_PATH`):

```bash
litestream replicate -config /etc/financia/litestream.yml
```

Disaster recovery restore to a fresh host:

```bash
litestream restore -config /etc/financia/litestream.yml -if-replica-exists -o /srv/financia-data/user_workspace.db /data/user_workspace.db
```

## 5. Observability

- Health check: `GET /api/health`
- Runtime metrics (event-loop lag, RSS/heap, gateway cache hit ratio, worker pool queue, DB stats): `GET /api/metrics` with `Authorization: Bearer $METRICS_TOKEN` or an authenticated admin session.
