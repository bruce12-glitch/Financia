/**
 * Configurable Financia Data Service Client.
 *
 * Points to a local DuckDB + FastAPI backend (e.g. http://127.0.0.1:8000) when
 * VITE_FINANCIA_DB_API_URL is configured, and falls back seamlessly to the
 * built-in Express + SQLite API (/api/v1/*, /api/db/*, /api/global/*) so the
 * app works identically in both local development and AI Studio cloud preview.
 */

export const API_BASE_URL: string = (
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_FINANCIA_DB_API_URL) ||
  ''
)
  .trim()
  .replace(/\/+$/, '');

export type CatalogHygieneStatus = 'verified_live' | 'stale_nav' | 'quarantined';

export interface V1SearchFundItem {
  scheme_code: string;
  isin: string | null;
  scheme_name: string;
  amc: string;
  structure?: string;
  instrument_type: string;
  asset_class: string;
  sub_category: string;
  plan_type: string;
  option_type: string;
  nav: number;
  nav_date: string;
  is_active: number;
  fund_aum_cr?: number | null;
  ter_direct?: number | null;
  ter_regular?: number | null;
  riskometer?: string | null;
  cagr_1y?: number | null;
  cagr_3y?: number | null;
  cagr_5y?: number | null;
  benchmark_3y?: number | null;
  sharpe?: number | null;
  max_drawdown?: number | null;
  hygiene_status?: CatalogHygieneStatus;
  hygiene_reason?: string | null;
  latest_nav_date?: string | null;
  business_days_stale?: number;
}

export interface V1UniformHolding {
  rank: number;
  name: string;
  isin: string | null;
  sector: string;
  asset_group: string;
  weight_pct: number;
}

export interface V1UniformAllocation {
  label: string;
  pct: number;
  color: string;
}

export interface V1UniformFundDossier {
  scheme_code: string;
  scheme_name: string;
  amc: string;
  isin: string | null;
  isin2: string | null;
  instrument_type: string;
  asset_class: string;
  sub_category: string;
  plan_type: string;
  option_type: string;
  nav: number;
  nav_date: string;
  is_active: boolean;
  inception_date: string;
  expense_ratio: number;
  ter_direct: number | null;
  ter_regular: number | null;
  aum_cr: number | null;
  riskometer: string | null;
  benchmark: string | null;
  fund_managers: string | null;
  exit_load: string | null;
  objective: string | null;
  asset_allocation: V1UniformAllocation[];
  top_10_holdings: V1UniformHolding[];
  holdings_source: 'sqlite_portfolio_holdings' | 'mandate_derived';
  share_classes?: Array<Record<string, unknown>>;
  direct_vs_regular?: Record<string, unknown>;
  hygiene_status?: CatalogHygieneStatus;
  hygiene_reason?: string | null;
  latest_nav_date?: string | null;
  business_days_stale?: number;
}

export interface V1OverlapResult {
  overlap_count: number;
  overlap_weight_pct: number;
  top_overlapping_securities: Array<{
    name: string;
    isin: string | null;
    sector: string;
    weight_a_pct: number;
    weight_b_pct: number;
    min_overlap_pct: number;
  }>;
}

export interface TerminalDbStats {
  totalSchemes: number;
  activeSchemes: number;
  etfCount: number;
  indexFundCount: number;
  fofCount: number;
  mutualFundCount: number;
  amcCount: number;
  latestNavDate: string | null;
}

export interface GlobalBenchmarkDossier {
  instrument: {
    symbol: string;
    name: string;
    exchange: string;
    country: string;
    currency: string;
    price: number;
    change: number;
    changePercent: number;
    dayHigh: number;
    dayLow: number;
    week52High: number;
    week52Low: number;
    expenseRatio: number | null;
    dividendYield: number | null;
    beta: number | null;
    isin: string;
    inceptionDate: string;
  };
  liveSource: string;
  news: Array<{
    id: string;
    headline: string;
    source: string;
    datetime: number;
    url: string;
  }>;
}

/**
 * Queries the built-in same-origin Express + SQLite API (/api/v1/*) first (zero CORS,
 * instant FTS5 over 11,500+ AMFI schemes), and falls back to an optional external
 * VITE_FINANCIA_DB_API_URL server only if same-origin is unavailable.
 */
let sameOriginApiCached: boolean | null = null;
let sameOriginApiPromise: Promise<boolean> | null = null;

export function isJsonResponse(res: Response): boolean {
  return (res.headers.get('content-type') || '').toLowerCase().includes('application/json');
}

export async function probeSameOriginApi(): Promise<boolean> {
  if (sameOriginApiCached !== null) return sameOriginApiCached;
  if (!sameOriginApiPromise) {
    sameOriginApiPromise = (async () => {
      try {
        const res = await fetch('/api/health', {
          method: 'GET',
          credentials: 'same-origin',
        });
        const ok = res.ok && isJsonResponse(res);
        sameOriginApiCached = ok;
        return ok;
      } catch {
        sameOriginApiCached = false;
        return false;
      }
    })();
  }
  return sameOriginApiPromise;
}

export function resolveApiUrl(apiPath: string): string {
  if (/^https?:\/\//i.test(apiPath)) return apiPath;
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  if (API_BASE_URL && sameOriginApiCached === false) {
    return `${API_BASE_URL}${normalizedPath}`;
  }
  return normalizedPath;
}

export async function apiFetch(apiPath: string, init?: RequestInit): Promise<Response> {
  if (/^https?:\/\//i.test(apiPath)) {
    return fetch(apiPath, init);
  }
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  if (!API_BASE_URL) {
    return fetch(normalizedPath, init);
  }
  const hasSameOrigin = await probeSameOriginApi();
  if (hasSameOrigin) {
    return fetch(normalizedPath, init);
  }
  return fetch(`${API_BASE_URL}${normalizedPath}`, {
    ...init,
    credentials: init?.credentials ?? 'include',
  });
}

/**
 * Queries the built-in same-origin Express + SQLite API (/api/v1/*) first (zero CORS,
 * instant FTS5 over 11,500+ AMFI schemes), and falls back to an optional external
 * VITE_FINANCIA_DB_API_URL server only if same-origin is unavailable or returns non-JSON.
 */
async function fetchWithLocalFallback<T>(
  v1Path: string,
  init?: RequestInit
): Promise<T | null> {
  const normalizedPath = v1Path.startsWith('/') ? v1Path : `/${v1Path}`;

  try {
    const res = await fetch(`/api${normalizedPath}`, init);
    if (res.ok && isJsonResponse(res)) {
      return (await res.json()) as T;
    }
  } catch {
    // Fall through to optional external API_BASE_URL if configured
  }

  if (API_BASE_URL) {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(`${API_BASE_URL}${normalizedPath}`, {
        ...init,
        credentials: init?.credentials ?? 'include',
        signal: init?.signal ?? controller.signal,
      });
      if (res.ok && isJsonResponse(res)) {
        return (await res.json()) as T;
      }
    } catch {
      return null;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  return null;
}

export async function fetchTerminalCatalogStats(): Promise<TerminalDbStats | null> {
  try {
    const res = await apiFetch('/api/db/terminal/stats');
    if (!res.ok || !isJsonResponse(res)) return null;
    return (await res.json()) as TerminalDbStats;
  } catch {
    return null;
  }
}

export interface V1PaginatedSearchResult {
  items: V1SearchFundItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface V1LiveNavRefreshResponse {
  schemeCode: string;
  updated: boolean;
  nav: number | null;
  navDate: string | null;
  source: 'mfapi_live' | 'amfi_navall' | 'sqlite_cached' | 'circuit_open';
  reason?: string;
}

export async function searchV1FundsPaginated(params: {
  q?: string;
  instrumentType?: string;
  category?: string;
  planType?: string;
  activeOnly?: boolean;
  limit?: number;
  offset?: number;
}): Promise<V1PaginatedSearchResult> {
  const sp = new URLSearchParams();
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  if (params.instrumentType && params.instrumentType !== 'ALL') {
    sp.set('instrument_type', params.instrumentType);
  }
  if (params.category && params.category !== 'ALL') {
    sp.set('category', params.category);
  }
  if (params.planType && params.planType !== 'ALL') {
    sp.set('plan_type', params.planType);
  }
  if (params.activeOnly) sp.set('active_only', 'true');
  const limit = params.limit ?? 25;
  const offset = params.offset ?? 0;
  sp.set('limit', String(limit));
  sp.set('offset', String(offset));

  const data = await fetchWithLocalFallback<{
    items?: V1SearchFundItem[];
    total?: number;
    limit?: number;
    offset?: number;
  }>(`/v1/funds/search?${sp.toString()}`);

  const items = Array.isArray(data?.items) ? data.items : [];
  return {
    items,
    total: typeof data?.total === 'number' ? data.total : items.length,
    limit: typeof data?.limit === 'number' ? data.limit : limit,
    offset: typeof data?.offset === 'number' ? data.offset : offset,
  };
}

export async function searchV1Funds(params: {
  q: string;
  instrumentType?: string;
  category?: string;
  planType?: string;
  activeOnly?: boolean;
  limit?: number;
  offset?: number;
}): Promise<V1SearchFundItem[]> {
  const res = await searchV1FundsPaginated(params);
  return res.items;
}

export async function refreshV1FundNav(
  schemeCode: string
): Promise<V1LiveNavRefreshResponse | null> {
  const clean = schemeCode.trim();
  if (!clean) return null;
  return fetchWithLocalFallback<V1LiveNavRefreshResponse>(
    `/v1/funds/${encodeURIComponent(clean)}/refresh-nav`,
    { method: 'POST' }
  );
}

export async function fetchV1FundDossier(
  schemeCode: string
): Promise<V1UniformFundDossier | null> {
  const clean = schemeCode.trim();
  if (!clean) return null;
  const data = await fetchWithLocalFallback<{ fund?: V1UniformFundDossier }>(
    `/v1/funds/${encodeURIComponent(clean)}`
  );
  return data?.fund ?? null;
}

export async function fetchV1PortfolioOverlap(
  fundA: string,
  fundB: string
): Promise<V1OverlapResult | null> {
  const sp = new URLSearchParams({ fund_a: fundA.trim(), fund_b: fundB.trim() });
  return fetchWithLocalFallback<V1OverlapResult>(`/v1/overlap?${sp.toString()}`);
}

export async function fetchGlobalExchangeDossier(
  symbol: string
): Promise<GlobalBenchmarkDossier | null> {
  try {
    const res = await apiFetch(`/api/global/dossier/${encodeURIComponent(symbol.trim())}`);
    if (!res.ok || !isJsonResponse(res)) return null;
    return (await res.json()) as GlobalBenchmarkDossier;
  } catch {
    return null;
  }
}

export interface ScreenerAstQueryPayload {
  ast: unknown;
  includeStale?: boolean;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  searchText?: string;
}

export interface ScreenerAstQueryResponse {
  items: V1SearchFundItem[];
  totalCount: number;
  appliedHygieneFilter: 'verified_live_only' | 'verified_and_stale';
  queryTimeMs: number;
}

export interface CatalogHygieneSummary {
  totalChecked: number;
  verifiedLive: number;
  staleNav: number;
  quarantined: number;
  whitelistedCount: number;
  referenceDate: string;
  checkedAt: string;
  topReasons: Array<{
    status: CatalogHygieneStatus;
    reason: string;
    count: number;
  }>;
  whitelisted?: Array<{
    scheme_code: string;
    reason: string;
    added_by: string;
    created_at: string;
  }>;
}

export async function executeScreenerAstQuery(
  payload: ScreenerAstQueryPayload
): Promise<{ data: ScreenerAstQueryResponse | null; error?: string }> {
  try {
    const res = await apiFetch('/api/db/terminal/screener/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!isJsonResponse(res)) {
      return { data: null, error: 'SQLite screener service returned a non-JSON response.' };
    }
    const json = (await res.json()) as Partial<ScreenerAstQueryResponse> & { error?: string };
    if (!res.ok) {
      return { data: null, error: json.error || 'Unable to execute screener query.' };
    }
    return {
      data: {
        items: Array.isArray(json.items) ? json.items : [],
        totalCount: Number(json.totalCount ?? 0),
        appliedHygieneFilter:
          json.appliedHygieneFilter === 'verified_and_stale'
            ? 'verified_and_stale'
            : 'verified_live_only',
        queryTimeMs: Number(json.queryTimeMs ?? 0),
      },
    };
  } catch {
    return { data: null, error: 'Network error while querying SQLite screener.' };
  }
}

export async function fetchCatalogHygieneSummary(): Promise<CatalogHygieneSummary | null> {
  try {
    const res = await apiFetch('/api/db/hygiene/summary');
    if (!res.ok || !isJsonResponse(res)) return null;
    const raw = (await res.json()) as CatalogHygieneSummary & { summary?: CatalogHygieneSummary };
    if (typeof raw.totalChecked === 'number') return raw;
    if (raw.summary && typeof raw.summary.totalChecked === 'number') return raw.summary;
    return null;
  } catch {
    return null;
  }
}

export async function fetchSavedScreenerPresets<T>(token: string): Promise<T[]> {
  try {
    const res = await apiFetch('/api/screener-presets', {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    });
    if (!res.ok || !isJsonResponse(res)) return [];
    const data = (await res.json()) as { presets?: T[] };
    return Array.isArray(data.presets) ? data.presets : [];
  } catch {
    return [];
  }
}

export async function saveUserScreenerPreset<T>(
  token: string,
  payload: {
    name: string;
    description?: string;
    ast: unknown;
    includeStale: boolean;
    sortBy: string;
    sortDir: 'asc' | 'desc';
  }
): Promise<{ preset: T | null; presets: T[]; error?: string }> {
  try {
    const res = await apiFetch('/api/screener-presets', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!isJsonResponse(res)) {
      return { preset: null, presets: [], error: 'Server returned a non-JSON response.' };
    }
    const data = (await res.json()) as { preset?: T; presets?: T[]; error?: string };
    if (!res.ok) {
      return { preset: null, presets: [], error: data.error || 'Failed to save screener preset.' };
    }
    return {
      preset: data.preset ?? null,
      presets: Array.isArray(data.presets) ? data.presets : [],
    };
  } catch {
    return { preset: null, presets: [], error: 'Network error saving screener preset.' };
  }
}

export async function deleteUserScreenerPreset<T>(
  token: string,
  presetId: string
): Promise<{ ok: boolean; presets: T[]; error?: string }> {
  try {
    const res = await apiFetch(`/api/screener-presets/${encodeURIComponent(presetId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    });
    if (!isJsonResponse(res)) {
      return { ok: false, presets: [], error: 'Server returned a non-JSON response.' };
    }
    const data = (await res.json()) as { ok?: boolean; presets?: T[]; error?: string };
    if (!res.ok) {
      return { ok: false, presets: [], error: data.error || 'Failed to delete screener preset.' };
    }
    return {
      ok: Boolean(data.ok),
      presets: Array.isArray(data.presets) ? data.presets : [],
    };
  } catch {
    return { ok: false, presets: [], error: 'Network error deleting screener preset.' };
  }
}

export interface V1PortfolioXrayPosition {
  schemeCode: string;
  marketValueInr: number;
  schemeName?: string;
  amc?: string;
  category?: string;
  expenseRatioPct?: number;
}

export interface V1PortfolioXrayResponse {
  xray: import('../utils/portfolioXrayEngine.ts').PortfolioXrayResult;
  stressAlerts: Array<{
    schemeCode: string;
    schemeName: string;
    assessment: import('../utils/sebiTaxonomyEngine.ts').LiquidityStressAssessment;
  }>;
  sebi2026Audits: Array<{
    schemeCode: string;
    schemeName: string;
    taxonomy: import('../utils/sebiTaxonomyEngine.ts').Sebi2026TaxonomyResult;
  }>;
  missingSchemeCodes: string[];
  generatedAtUtc: string;
}

export interface V1FundStressTestResponse {
  available: boolean;
  schemeCode: string;
  schemeName: string;
  category: string;
  sebi2026: import('../utils/sebiTaxonomyEngine.ts').Sebi2026TaxonomyResult;
  stress: import('../utils/sebiTaxonomyEngine.ts').SchemeLiquidityStressRecord | null;
  assessment: import('../utils/sebiTaxonomyEngine.ts').LiquidityStressAssessment | null;
  reason: string | null;
}

export async function fetchPortfolioXray(payload: {
  positions: V1PortfolioXrayPosition[];
  passiveBenchmarkTerPct?: number;
  assumedAnnualReturnPct?: number;
}): Promise<V1PortfolioXrayResponse | null> {
  return fetchWithLocalFallback<V1PortfolioXrayResponse>('/v1/portfolio/xray', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchFundStressTest(
  schemeCode: string
): Promise<V1FundStressTestResponse | null> {
  const clean = schemeCode.trim();
  if (!clean) return null;
  return fetchWithLocalFallback<V1FundStressTestResponse>(
    `/v1/funds/${encodeURIComponent(clean)}/stress-test`
  );
}

export interface V1FundAnalyticsResponse {
  schemeCode: string;
  schemeName: string;
  amc: string;
  isin: string | null;
  instrumentType: string;
  assetClass: string;
  subCategory: string;
  planType: string;
  optionType: string;
  latestNav: number;
  latestNavDate: string;
  dayChange: number | null;
  dayChangePct: number | null;
  historySource: 'mfapi_live' | 'sqlite_nav_master' | 'catalog_snapshot';
  navHistory: Array<{ date: string; nav: number }>;
  trailingReturns: {
    d1Pct: number | null;
    w1Pct: number | null;
    m1Pct: number | null;
    m3Pct: number | null;
    m6Pct: number | null;
    ytdPct: number | null;
    y1Pct: number | null;
    y3CagrPct: number | null;
    y5CagrPct: number | null;
    inceptionCagrPct: number | null;
  };
  riskMetrics: {
    annualizedVolatilityPct: number | null;
    sharpeRatio: number | null;
    sortinoRatio: number | null;
    maxDrawdownPct: number | null;
    maxDrawdownPeakDate: string | null;
    maxDrawdownTroughDate: string | null;
    calmarRatio: number | null;
    var95MonthlyPct: number | null;
    positiveDaysPct: number | null;
    observationCount: number;
    startDate: string | null;
    endDate: string | null;
    riskFreeRatePct: number;
  };
  costAnalysis: {
    terDirectPct: number | null;
    terRegularPct: number | null;
    spreadBps: number | null;
    estimated10YrFeeDiffOn10LInr: number | null;
  };
  peerBenchmark: {
    subCategory: string;
    cohortSize: number;
    medianTerPct: number | null;
    median1yPct: number | null;
    median3yPct: number | null;
    median5yPct: number | null;
    medianSharpe: number | null;
    medianMaxDrawdownPct: number | null;
    terCostPercentile: number | null;
    cagr3yPercentile: number | null;
    sharpePercentile: number | null;
    peers: Array<{
      schemeCode: string;
      schemeName: string;
      amc: string;
      planType: string;
      nav: number;
      navDate: string;
      aumCr: number | null;
      terPct: number | null;
      cagr1y: number | null;
      cagr3y: number | null;
      cagr5y: number | null;
      sharpe: number | null;
      maxDrawdown: number | null;
    }>;
  };
  sebi2026: import('../utils/sebiTaxonomyEngine.ts').Sebi2026TaxonomyResult;
  hygiene: {
    status: CatalogHygieneStatus;
    reason: string;
    latestNavDate: string;
    businessDaysStale: number;
  };
  cacheStatus?: string;
  updatedAtUtc?: string;
}

export async function fetchV1FundAnalytics(
  schemeCode: string
): Promise<V1FundAnalyticsResponse | null> {
  const clean = schemeCode.trim();
  if (!clean) return null;
  return fetchWithLocalFallback<V1FundAnalyticsResponse>(
    `/v1/funds/${encodeURIComponent(clean)}/analytics`
  );
}

export interface GoldKlineCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface GoldKlinesResponse {
  source: string;
  symbol: string;
  interval: string;
  candles: GoldKlineCandle[];
}

export async function fetchGoldSpotKlines(
  symbol = 'PAXGUSDT',
  interval = '1d',
  limit = 30
): Promise<GoldKlinesResponse | null> {
  try {
    const qs = new URLSearchParams({
      symbol,
      interval,
      limit: String(limit),
    });
    const res = await apiFetch(`/api/gold/klines?${qs.toString()}`);
    if (!res.ok || !isJsonResponse(res)) return null;
    return (await res.json()) as GoldKlinesResponse;
  } catch {
    return null;
  }
}

export interface AiStatusResponse {
  configured: boolean;
  model: string;
}

export interface AiResearchResponse {
  source: string;
  dataGroundingSource: string;
  ticker: string;
  analysis: string;
}

export interface AiPortfolioResponse {
  source: string;
  answer: string;
}

export interface AiApiResult<T> {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  data?: T;
}

export async function fetchAiStatus(): Promise<AiStatusResponse | null> {
  try {
    const res = await apiFetch('/api/ai/status');
    if (!res.ok || !isJsonResponse(res)) return null;
    return (await res.json()) as AiStatusResponse;
  } catch {
    return null;
  }
}

export async function postAiResearch(params: {
  token: string;
  ticker: string;
  mode?: 'perseus' | 'antigravity';
  question?: string;
}): Promise<AiApiResult<AiResearchResponse>> {
  try {
    const res = await apiFetch('/api/ai/research', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        ticker: params.ticker,
        mode: params.mode || 'perseus',
        question: params.question,
      }),
    });
    const payload = (await res.json().catch(() => ({}))) as Partial<AiResearchResponse> & {
      error?: string;
      code?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: payload.code,
        error: payload.error || `Request failed (${res.status})`,
      };
    }
    return {
      ok: true,
      status: res.status,
      data: payload as AiResearchResponse,
    };
  } catch {
    return { ok: false, status: 0, error: 'Network error contacting AI research service.' };
  }
}

export async function postAiPortfolio(params: {
  token: string;
  portfolioName: string;
  totalNetWorth: number;
  xirr: number;
  holdingsSummary: string;
  question: string;
}): Promise<AiApiResult<AiPortfolioResponse>> {
  try {
    const res = await apiFetch('/api/ai/portfolio', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        portfolioName: params.portfolioName,
        totalNetWorth: params.totalNetWorth,
        xirr: params.xirr,
        holdingsSummary: params.holdingsSummary,
        question: params.question,
      }),
    });
    const payload = (await res.json().catch(() => ({}))) as Partial<AiPortfolioResponse> & {
      error?: string;
      code?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: payload.code,
        error: payload.error || `Request failed (${res.status})`,
      };
    }
    return {
      ok: true,
      status: res.status,
      data: payload as AiPortfolioResponse,
    };
  } catch {
    return { ok: false, status: 0, error: 'Network error contacting AI portfolio service.' };
  }
}

export interface HygieneWhitelistEntry {
  scheme_code: string;
  reason: string;
  added_by: string;
  created_at: string;
}

export interface GatewayCircuitSnapshot {
  provider: string;
  state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  consecutiveFailures: number;
  openedAtMs: number | null;
  lastError: string | null;
}

export interface GatewayMetricsResponse {
  gateway: {
    l1Entries: number;
    maxL1Entries: number;
    hits: number;
    staleHits: number;
    misses: number;
    coalescedRequests: number;
    backgroundRefreshes: number;
    hitRatioPct: number;
    circuits: GatewayCircuitSnapshot[];
    lastAmfiSyncUtc: string | null;
    uptimeSeconds: number;
  };
  catalog: TerminalDbStats;
  lastSync: {
    parsedCount?: number;
    updatedCount?: number;
    finishedAtUtc?: string;
  } | null;
}

export async function fetchGatewayTelemetry(
  token: string
): Promise<GatewayMetricsResponse | null> {
  try {
    const res = await apiFetch('/api/db/gateway/metrics', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok || !isJsonResponse(res)) return null;
    return (await res.json()) as GatewayMetricsResponse;
  } catch {
    return null;
  }
}

export async function fetchHygieneWhitelist(
  token: string
): Promise<{ ok: boolean; status: number; whitelisted: HygieneWhitelistEntry[]; error?: string }> {
  try {
    const res = await apiFetch('/api/db/hygiene/whitelist', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = (await res.json().catch(() => ({}))) as {
      whitelisted?: HygieneWhitelistEntry[];
      error?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        whitelisted: [],
        error: payload.error || `Error ${res.status}`,
      };
    }
    return {
      ok: true,
      status: res.status,
      whitelisted: Array.isArray(payload.whitelisted) ? payload.whitelisted : [],
    };
  } catch {
    return { ok: false, status: 0, whitelisted: [], error: 'Network error loading whitelist.' };
  }
}

export async function putHygieneWhitelist(
  token: string,
  schemeCode: string,
  reason: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await apiFetch(
      `/api/db/hygiene/whitelist/${encodeURIComponent(schemeCode.trim())}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason }),
      }
    );
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    return res.ok ? { ok: true } : { ok: false, error: payload.error || `Error ${res.status}` };
  } catch {
    return { ok: false, error: 'Network error updating whitelist.' };
  }
}

export async function deleteHygieneWhitelist(
  token: string,
  schemeCode: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await apiFetch(
      `/api/db/hygiene/whitelist/${encodeURIComponent(schemeCode.trim())}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    return res.ok ? { ok: true } : { ok: false, error: payload.error || `Error ${res.status}` };
  } catch {
    return { ok: false, error: 'Network error deleting whitelist entry.' };
  }
}


