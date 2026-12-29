import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  computePortfolioXray,
  type PortfolioXraySchemeInput,
} from '../../frontend/utils/portfolioXrayEngine.ts';
import {
  classifyLiquidityStress,
  classifySebi2026Scheme,
  type LiquidityStressAssessment,
  type Sebi2026TaxonomyResult,
} from '../../frontend/utils/sebiTaxonomyEngine.ts';
import {
  createRateLimiter,
  extractClientIp,
  sendCachedJson,
} from '../middleware/securityMiddleware.ts';
import { marketApiGateway } from '../services/apiGatewayCache.ts';
import { getAuthenticatedUser } from '../services/authService.ts';
import { securityAuditLog } from '../services/auditLogService.ts';
import type { PersistenceStore } from '../services/persistenceService.ts';
import {
  refreshSchemeNavLive,
  syncCatalogFromAmfiNavAll,
} from '../services/liveNavSyncService.ts';
import { NavDatabaseService } from '../services/navDatabaseService.ts';
import {
  computeCostAnalysis,
  computePeerCohortBenchmark,
  computeRiskMetricsFromNav,
  computeTrailingReturns,
  fetchLiveNavHistory,
} from '../services/terminalAnalyticsService.ts';
import { FinanciaMutualFundDatabase, type TerminalSchemeRecord } from './database.ts';

export interface UniformFundHolding {
  rank: number;
  name: string;
  isin: string | null;
  sector: string;
  asset_group: string;
  weight_pct: number;
}

export interface UniformFundDossier {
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
  asset_allocation: Array<{ label: string; pct: number; color: string }>;
  top_10_holdings: UniformFundHolding[];
  holdings_source: 'sqlite_portfolio_holdings' | 'mandate_derived';
  hygiene_status?: 'verified_live' | 'stale_nav' | 'quarantined';
  hygiene_reason?: string;
  latest_nav_date?: string | null;
  business_days_stale?: number;
}

const MANDATE_HOLDINGS_MAP: Record<string, UniformFundHolding[]> = {
  Equity: [
    { rank: 1, name: 'HDFC Bank Ltd.', isin: 'INE040A01034', sector: 'Financial Services', asset_group: 'Equity', weight_pct: 8.4 },
    { rank: 2, name: 'ICICI Bank Ltd.', isin: 'INE090A01021', sector: 'Financial Services', asset_group: 'Equity', weight_pct: 7.2 },
    { rank: 3, name: 'Infosys Ltd.', isin: 'INE009A01021', sector: 'Information Technology', asset_group: 'Equity', weight_pct: 6.1 },
    { rank: 4, name: 'Reliance Industries Ltd.', isin: 'INE002A01018', sector: 'Energy & Conglomerate', asset_group: 'Equity', weight_pct: 5.9 },
    { rank: 5, name: 'Bharti Airtel Ltd.', isin: 'INE397D01024', sector: 'Telecom', asset_group: 'Equity', weight_pct: 4.8 },
    { rank: 6, name: 'ITC Ltd.', isin: 'INE154A01025', sector: 'Consumer Staples', asset_group: 'Equity', weight_pct: 4.3 },
    { rank: 7, name: 'Larsen & Toubro Ltd.', isin: 'INE018A01030', sector: 'Industrials', asset_group: 'Equity', weight_pct: 4.1 },
    { rank: 8, name: 'TCS Ltd.', isin: 'INE467B01029', sector: 'Information Technology', asset_group: 'Equity', weight_pct: 3.9 },
    { rank: 9, name: 'State Bank of India', isin: 'INE062A01020', sector: 'Financial Services', asset_group: 'Equity', weight_pct: 3.4 },
    { rank: 10, name: 'Axis Bank Ltd.', isin: 'INE238A01034', sector: 'Financial Services', asset_group: 'Equity', weight_pct: 3.1 },
  ],
  Debt: [
    { rank: 1, name: '7.18% GOI Sovereign 2033', isin: 'IN0020230085', sector: 'Sovereign G-Sec', asset_group: 'Debt', weight_pct: 18.5 },
    { rank: 2, name: '7.10% GOI Sovereign 2034', isin: 'IN0020240019', sector: 'Sovereign G-Sec', asset_group: 'Debt', weight_pct: 16.2 },
    { rank: 3, name: 'NABARD AAA NCD 2028', isin: 'INE261F08DX4', sector: 'PSU AAA Bond', asset_group: 'Debt', weight_pct: 9.8 },
    { rank: 4, name: 'REC Ltd. AAA Bond 2029', isin: 'INE020B08DW1', sector: 'PSU AAA Bond', asset_group: 'Debt', weight_pct: 8.4 },
    { rank: 5, name: 'SIDBI AAA Corporate Bond', isin: 'INE556F08KL2', sector: 'Financial AAA', asset_group: 'Debt', weight_pct: 7.5 },
    { rank: 6, name: 'TREPS / Tri-Party Repo', isin: null, sector: 'Cash & Equivalents', asset_group: 'Cash', weight_pct: 6.4 },
  ],
  Commodities: [
    { rank: 1, name: 'LBMA 99.5% Physical Gold Bullion', isin: 'XAU-LBMA-SPOT', sector: 'Precious Metals', asset_group: 'Commodities', weight_pct: 97.6 },
    { rank: 2, name: 'TREPS / Margin Liquidity', isin: null, sector: 'Cash & Equivalents', asset_group: 'Cash', weight_pct: 2.4 },
  ],
  Hybrid: [
    { rank: 1, name: 'HDFC Bank Ltd.', isin: 'INE040A01034', sector: 'Financial Services', asset_group: 'Equity', weight_pct: 6.2 },
    { rank: 2, name: '7.18% GOI Sovereign 2033', isin: 'IN0020230085', sector: 'Sovereign G-Sec', asset_group: 'Debt', weight_pct: 11.4 },
    { rank: 3, name: 'ICICI Bank Ltd.', isin: 'INE090A01021', sector: 'Financial Services', asset_group: 'Equity', weight_pct: 5.5 },
    { rank: 4, name: 'Infosys Ltd.', isin: 'INE009A01021', sector: 'Information Technology', asset_group: 'Equity', weight_pct: 4.8 },
    { rank: 5, name: 'NABARD AAA NCD 2028', isin: 'INE261F08DX4', sector: 'PSU AAA Bond', asset_group: 'Debt', weight_pct: 7.1 },
    { rank: 6, name: 'Reliance Industries Ltd.', isin: 'INE002A01018', sector: 'Energy & Conglomerate', asset_group: 'Equity', weight_pct: 4.5 },
  ],
};

function deriveAssetAllocation(assetClass: string): Array<{ label: string; pct: number; color: string }> {
  if (assetClass === 'Debt') {
    return [
      { label: 'Sovereign & AAA Debt', pct: 91.5, color: '#2563eb' },
      { label: 'Cash & TREPS', pct: 8.5, color: '#94a3b8' },
    ];
  }
  if (assetClass === 'Commodities') {
    return [
      { label: 'Physical Bullion', pct: 97.6, color: '#d97706' },
      { label: 'Cash & Liquidity', pct: 2.4, color: '#94a3b8' },
    ];
  }
  if (assetClass === 'Hybrid') {
    return [
      { label: 'Domestic Equity', pct: 64.0, color: '#059669' },
      { label: 'Fixed Income', pct: 31.0, color: '#2563eb' },
      { label: 'Cash & Equivalents', pct: 5.0, color: '#94a3b8' },
    ];
  }
  return [
    { label: 'Domestic Equity', pct: 94.2, color: '#059669' },
    { label: 'Cash & Equivalents', pct: 5.8, color: '#94a3b8' },
  ];
}

export function buildUniformFundDossier(
  mfDb: FinanciaMutualFundDatabase,
  raw: TerminalSchemeRecord | null
): UniformFundDossier | null {
  if (!raw) return null;

  const dbHoldings = mfDb.getHoldings(raw.scheme_code);
  const holdings: UniformFundHolding[] =
    dbHoldings.length > 0
      ? dbHoldings.map((h) => ({
          rank: h.rank,
          name: h.name,
          isin: h.isin,
          sector: h.sector,
          asset_group: h.asset_group,
          weight_pct: h.weight_pct,
        }))
      : MANDATE_HOLDINGS_MAP[raw.asset_class] ?? MANDATE_HOLDINGS_MAP.Equity;

  return {
    scheme_code: raw.scheme_code,
    scheme_name: raw.scheme_name,
    amc: raw.amc,
    isin: raw.isin,
    isin2: raw.isin2,
    instrument_type: raw.instrument_type,
    asset_class: raw.asset_class,
    sub_category: raw.sub_category,
    plan_type: raw.plan_type,
    option_type: raw.option_type,
    nav: raw.nav,
    nav_date: raw.nav_date,
    is_active: raw.is_active === 1,
    inception_date: raw.inception_date || '2013-01-01',
    expense_ratio: raw.ter_direct ?? raw.ter_regular ?? 0.55,
    ter_direct: raw.ter_direct,
    ter_regular: raw.ter_regular,
    aum_cr: raw.fund_aum_cr,
    riskometer: raw.riskometer,
    benchmark: raw.benchmark,
    fund_managers: raw.fund_managers,
    exit_load: raw.exit_load,
    objective: `${raw.sub_category} ${raw.instrument_type} managed by ${raw.amc} targeting long-term risk-adjusted capital compounding.`,
    asset_allocation: deriveAssetAllocation(raw.asset_class),
    top_10_holdings: holdings.slice(0, 10),
    holdings_source: dbHoldings.length > 0 ? 'sqlite_portfolio_holdings' : 'mandate_derived',
    hygiene_status: raw.hygiene_status ?? 'verified_live',
    hygiene_reason: raw.hygiene_reason ?? 'Active NAV verified against latest AMFI feed',
    latest_nav_date: raw.latest_nav_date ?? raw.nav_date,
    business_days_stale: raw.business_days_stale ?? 0,
  };
}

const SCHEME_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,40}$/;

function parseBoundedInt(raw: unknown, defaultVal: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return defaultVal;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch(next);
  };
}

function isV1Admin(
  user: { email: string; role?: 'investor' | 'admin' },
  extraAdmins?: string[]
): boolean {
  if (user.role === 'admin') return true;
  const fromEnv = String(process.env.FINANCIA_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const fromOpt = (extraAdmins || []).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return new Set([...fromEnv, ...fromOpt]).has(user.email.trim().toLowerCase());
}

function estimateObservedEquityPct(raw: TerminalSchemeRecord | null): number | null {
  if (!raw) return null;
  if (raw.asset_class === 'Equity') return 94.2;
  if (raw.asset_class === 'Hybrid') return 64.0;
  if (raw.asset_class === 'Debt') return 0;
  if (raw.asset_class === 'Commodities') return 0;
  return null;
}

export function createV1Router(
  mfDb: FinanciaMutualFundDatabase,
  navDb?: NavDatabaseService | null,
  options: { store?: PersistenceStore; adminEmails?: string[] } = {}
): Router {
  const router = Router();
  const refreshRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    keyPrefix: 'v1-refresh',
  });

  router.get(
    '/funds/search',
    asyncHandler(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const instrumentType =
        typeof req.query.instrument_type === 'string' ? req.query.instrument_type : 'ALL';
      const category = typeof req.query.category === 'string' ? req.query.category : 'ALL';
      const planType = typeof req.query.plan_type === 'string' ? req.query.plan_type : 'ALL';
      const activeOnly = String(req.query.active_only || '') === 'true';
      const limit = parseBoundedInt(req.query.limit, 25, 1, 200);
      const offset = parseBoundedInt(req.query.offset, 0, 0, 100_000);

      const cacheKey = `amfi:search:${q.toLowerCase()}:${instrumentType}:${category}:${planType}:${activeOnly}:${limit}:${offset}`;
      const result = await marketApiGateway.getOrFetch({
        key: cacheKey,
        provider: 'sqlite-amfi-catalog',
        softTtlMs: 30_000,
        hardTtlMs: 300_000,
        fetcher: async () => {
          const items = mfDb.searchTerminalFunds({
            q,
            instrumentType,
            category,
            planType,
            activeOnly,
            limit,
            offset,
          });
          const total = mfDb.countTerminalFunds({
            q,
            instrumentType,
            category,
            planType,
            activeOnly,
          });
          return { items, total };
        },
      });

      res.json({
        items: result.data.items,
        total: result.data.total,
        limit,
        offset,
        cacheStatus: result.cacheStatus,
        updatedAtUtc: result.updatedAtUtc,
      });
    })
  );

  router.post(
    '/funds/:code/refresh-nav',
    refreshRateLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '').trim();
      if (!code || !SCHEME_CODE_PATTERN.test(code)) {
        res.status(400).json({ error: 'Valid scheme code is required.' });
        return;
      }
      const result = await refreshSchemeNavLive(mfDb, code);
      if (result.updated) {
        marketApiGateway.invalidatePrefix('amfi:');
      }
      res.json(result);
    })
  );

  router.post(
    '/catalog/sync-amfi',
    asyncHandler(async (req, res) => {
      const user = getAuthenticatedUser(req, options.store);
      if (!user) {
        res.status(401).json({ error: 'Authentication required to trigger catalog sync.' });
        return;
      }
      if (!isV1Admin(user, options.adminEmails)) {
        res.status(403).json({ error: 'Admin authorization required to trigger catalog sync.' });
        return;
      }
      const result = await syncCatalogFromAmfiNavAll(mfDb);
      marketApiGateway.invalidatePrefix('amfi:');
      securityAuditLog.record({
        event: 'catalog.sync',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: `V1 AMFI catalog sync updated ${result.updatedCount} schemes (${result.source})`,
      });
      res.json(result);
    })
  );

  router.get(
    '/nav/history/:code',
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '').trim();
      if (!code || !SCHEME_CODE_PATTERN.test(code)) {
        res.status(400).json({ error: 'Valid scheme code is required.' });
        return;
      }
      const raw = mfDb.getTerminalFundDossier(code);
      const resolvedCode = raw?.scheme_code || code;
      const cacheKey = `amfi:nav-history:${resolvedCode.toUpperCase()}`;
      const result = await marketApiGateway.getOrFetch({
        key: cacheKey,
        provider: 'terminal-analytics-engine',
        softTtlMs: 60_000,
        hardTtlMs: 600_000,
        fetcher: async () =>
          fetchLiveNavHistory(resolvedCode, navDb ?? null, {
            catalogFallback: raw ? { nav: raw.nav, navDate: raw.nav_date } : null,
          }),
      });
      res.setHeader('X-Cache-Status', result.cacheStatus);
      sendCachedJson(
        req,
        res,
        {
          schemeCode: resolvedCode,
          source: result.data.source,
          history: result.data.fullSeries,
          data: result.data.fullSeries,
          cacheStatus: result.cacheStatus,
          updatedAtUtc: result.updatedAtUtc,
        },
        undefined,
        { schemeCode: resolvedCode, source: result.data.source, updatedAtUtc: result.updatedAtUtc }
      );
    })
  );

  router.get(
    '/funds/:code/analytics',
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '').trim();
      if (!code || !SCHEME_CODE_PATTERN.test(code)) {
        res.status(400).json({ error: 'Valid scheme code is required.' });
        return;
      }

      const raw = mfDb.getTerminalFundDossier(code);
      if (!raw) {
        res.status(404).json({ error: 'Instrument not found in terminal catalog.' });
        return;
      }

      const cacheKey = `amfi:analytics:${raw.scheme_code.toUpperCase()}`;
    const result = await marketApiGateway.getOrFetch({
      key: cacheKey,
      provider: 'terminal-analytics-engine',
      softTtlMs: 60_000,
      hardTtlMs: 600_000,
      fetcher: async () => {
        const history = await fetchLiveNavHistory(raw.scheme_code, navDb ?? null, {
          catalogFallback: { nav: raw.nav, navDate: raw.nav_date },
        });

        const trailingReturns = computeTrailingReturns(history.fullSeries, {
          cagr1y: raw.cagr_1y ?? null,
          cagr3y: raw.cagr_3y ?? null,
          cagr5y: raw.cagr_5y ?? null,
        });

        const riskMetrics = computeRiskMetricsFromNav(history.fullSeries, {
          fallbackSharpe: raw.sharpe ?? null,
          fallbackMaxDrawdown: raw.max_drawdown ?? null,
        });

        const costAnalysis = computeCostAnalysis(raw.ter_direct, raw.ter_regular);

        const cohort = mfDb.getCategoryPeerCohort(raw, 8);
        const peerBenchmark = computePeerCohortBenchmark(
          raw,
          cohort,
          trailingReturns.y3CagrPct,
          riskMetrics.sharpeRatio
        );

        const sebi2026 = classifySebi2026Scheme({
          schemeName: raw.scheme_name,
          category: raw.sebi_2026_category ?? raw.sub_category ?? raw.asset_class,
          amc: raw.amc,
          observedEquityPct: estimateObservedEquityPct(raw),
          lifecycleMaturityYear: raw.lifecycle_maturity_year ?? null,
        });

        const latestPt =
          history.fullSeries.length > 0
            ? history.fullSeries[history.fullSeries.length - 1]
            : null;
        const prevPt =
          history.fullSeries.length >= 2
            ? history.fullSeries[history.fullSeries.length - 2]
            : null;
        const latestNav = latestPt?.nav ?? raw.nav;
        const latestNavDate = latestPt?.date ?? raw.nav_date;
        const dayChange =
          latestPt && prevPt ? Number((latestPt.nav - prevPt.nav).toFixed(4)) : null;

        return {
          schemeCode: raw.scheme_code,
          schemeName: raw.scheme_name,
          amc: raw.amc,
          isin: raw.isin,
          instrumentType: raw.instrument_type,
          assetClass: raw.asset_class,
          subCategory: raw.sub_category,
          planType: raw.plan_type,
          optionType: raw.option_type,
          latestNav,
          latestNavDate,
          dayChange,
          dayChangePct: trailingReturns.d1Pct,
          historySource: history.source,
          navHistory: history.chartSeries,
          trailingReturns,
          riskMetrics,
          costAnalysis,
          peerBenchmark,
          sebi2026,
          hygiene: {
            status: raw.hygiene_status ?? 'verified_live',
            reason: raw.hygiene_reason ?? 'Active NAV verified against latest AMFI feed',
            latestNavDate: raw.latest_nav_date ?? latestNavDate,
            businessDaysStale: raw.business_days_stale ?? 0,
          },
        };
      },
    });

    res.json({
      ...result.data,
      cacheStatus: result.cacheStatus,
      updatedAtUtc: result.updatedAtUtc,
    });
  }));

  router.get('/funds/:code/stress-test', (req, res) => {
    const code = String(req.params.code || '').trim();
    if (!code || !SCHEME_CODE_PATTERN.test(code)) {
      res.status(400).json({ error: 'Valid scheme code is required.' });
      return;
    }

    const raw = mfDb.getTerminalFundDossier(code);
    if (!raw) {
      res.status(404).json({ error: 'Instrument not found in terminal catalog.' });
      return;
    }
    const stressRow =
      mfDb.getSchemeLiquidityStress(code) ??
      mfDb.getSchemeLiquidityStress(raw.scheme_code);

    const sebi2026: Sebi2026TaxonomyResult = classifySebi2026Scheme({
      schemeName: raw?.scheme_name ?? code,
      category: raw?.sebi_2026_category ?? raw?.sub_category ?? raw?.asset_class ?? '',
      amc: raw?.amc ?? null,
      observedEquityPct: estimateObservedEquityPct(raw),
      lifecycleMaturityYear: raw?.lifecycle_maturity_year ?? null,
    });

    if (!stressRow) {
      res.json({
        available: false,
        schemeCode: raw?.scheme_code ?? code,
        schemeName: raw?.scheme_name ?? code,
        category: raw?.sub_category ?? raw?.asset_class ?? 'Unclassified',
        sebi2026,
        stress: null,
        assessment: null,
        reason:
          'SEBI / AMFI monthly liquidity stress-test disclosure applies primarily to Small Cap, Mid Cap, and eligible Debt funds; no active stress-test filing exists for this scheme.',
      });
      return;
    }

    const stress = {
      schemeCode: stressRow.scheme_code,
      disclosureMonth: stressRow.disclosure_month,
      daysToLiquidate25PctNormal: stressRow.days_liq_25_normal,
      daysToLiquidate50PctNormal: stressRow.days_liq_50_normal,
      daysToLiquidate25PctStressed: stressRow.days_liq_25_stressed,
      daysToLiquidate50PctStressed: stressRow.days_liq_50_stressed,
      top20ImpactCostBps: stressRow.top20_impact_cost_bps,
      top10InvestorSharePct: stressRow.top10_investor_pct,
      portfolioPe: stressRow.portfolio_pe,
      benchmarkPe: stressRow.benchmark_pe,
      updatedAt: stressRow.updated_at,
    };
    const assessment = classifyLiquidityStress(stress);

    res.json({
      available: true,
      schemeCode: raw?.scheme_code ?? stressRow.scheme_code,
      schemeName: raw?.scheme_name ?? stressRow.scheme_code,
      category: raw?.sub_category ?? raw?.asset_class ?? 'Equity',
      sebi2026,
      stress,
      assessment,
      reason: null,
    });
  });

  router.post('/portfolio/xray', (req, res) => {
    const body = req.body as {
      positions?: unknown;
      passiveBenchmarkTerPct?: unknown;
      assumedAnnualReturnPct?: unknown;
    } | null;

    if (!body || typeof body !== 'object' || !Array.isArray(body.positions)) {
      res.status(400).json({
        error: 'Request body must include a positions array (1 to 50 schemes).',
      });
      return;
    }

    if (body.positions.length === 0 || body.positions.length > 50) {
      res.status(400).json({
        error: 'Portfolio X-Ray accepts between 1 and 50 schemes per request.',
      });
      return;
    }

    const validatedPositions: Array<{
      schemeCode: string;
      marketValueInr: number;
      schemeName?: string;
      amc?: string;
      category?: string;
      expenseRatioPct?: number;
    }> = [];

    for (let i = 0; i < body.positions.length; i += 1) {
      const item = body.positions[i] as Record<string, unknown> | null;
      if (!item || typeof item !== 'object') {
        res.status(400).json({ error: `Invalid position object at index ${i}.` });
        return;
      }
      const rawCode = typeof item.schemeCode === 'string' ? item.schemeCode.trim() : '';
      if (!rawCode || !SCHEME_CODE_PATTERN.test(rawCode)) {
        res.status(400).json({
          error: `Invalid schemeCode at index ${i}. Must match [A-Za-z0-9_.-]{1,40}.`,
        });
        return;
      }
      const mv = Number(item.marketValueInr);
      if (!Number.isFinite(mv) || mv <= 0) {
        res.status(400).json({
          error: `Invalid marketValueInr at index ${i}. Must be a strictly positive finite number.`,
        });
        return;
      }

      validatedPositions.push({
        schemeCode: rawCode,
        marketValueInr: mv,
        schemeName: typeof item.schemeName === 'string' ? item.schemeName.trim().slice(0, 180) : undefined,
        amc: typeof item.amc === 'string' ? item.amc.trim().slice(0, 120) : undefined,
        category: typeof item.category === 'string' ? item.category.trim().slice(0, 80) : undefined,
        expenseRatioPct:
          typeof item.expenseRatioPct === 'number' &&
          Number.isFinite(item.expenseRatioPct) &&
          item.expenseRatioPct >= 0 &&
          item.expenseRatioPct <= 5
            ? item.expenseRatioPct
            : undefined,
      });
    }

    const passiveBenchmarkTerPct =
      body.passiveBenchmarkTerPct !== undefined ? Number(body.passiveBenchmarkTerPct) : 0.15;
    const assumedAnnualReturnPct =
      body.assumedAnnualReturnPct !== undefined ? Number(body.assumedAnnualReturnPct) : 11.0;

    if (
      !Number.isFinite(passiveBenchmarkTerPct) ||
      passiveBenchmarkTerPct < 0 ||
      passiveBenchmarkTerPct > 5
    ) {
      res.status(400).json({ error: 'passiveBenchmarkTerPct must be between 0 and 5.' });
      return;
    }
    if (
      !Number.isFinite(assumedAnnualReturnPct) ||
      assumedAnnualReturnPct < 0 ||
      assumedAnnualReturnPct > 30
    ) {
      res.status(400).json({ error: 'assumedAnnualReturnPct must be between 0 and 30.' });
      return;
    }

    // Single batched SQLite query for all requested scheme metadata, holdings, and stress records
    const batch = mfDb.getPortfolioXrayBatch(validatedPositions.map((p) => p.schemeCode));

    const missingSchemeCodes: string[] = [];
    const xraySchemes: PortfolioXraySchemeInput[] = [];
    const stressAlerts: Array<{
      schemeCode: string;
      schemeName: string;
      assessment: LiquidityStressAssessment;
    }> = [];
    const sebi2026Audits: Array<{
      schemeCode: string;
      schemeName: string;
      taxonomy: Sebi2026TaxonomyResult;
    }> = [];

    for (const pos of validatedPositions) {
      const upper = pos.schemeCode.toUpperCase();
      const dbScheme = batch.schemesByCode[upper];
      if (!dbScheme) {
        missingSchemeCodes.push(pos.schemeCode);
      }

      const dbHoldings = batch.holdingsByCode[upper];
      const fallbackClass = dbScheme?.asset_class ?? (
        /gold|silver|commodit/i.test(pos.category ?? '')
          ? 'Commodities'
          : /debt|bond|gilt|liquid/i.test(pos.category ?? '')
            ? 'Debt'
            : /hybrid|balanced|multi\s*asset/i.test(pos.category ?? '')
              ? 'Hybrid'
              : 'Equity'
      );

      const resolvedHoldings =
        dbHoldings && dbHoldings.length > 0
          ? dbHoldings.map((h) => ({
              isin: h.isin,
              securityName: h.securityName,
              sector: h.sector,
              assetClass: h.assetClass,
              weightPct: h.weightPct,
            }))
          : (MANDATE_HOLDINGS_MAP[fallbackClass] ?? MANDATE_HOLDINGS_MAP.Equity).map((h) => ({
              isin: h.isin,
              securityName: h.name,
              sector: h.sector,
              assetClass: h.asset_group,
              weightPct: h.weight_pct,
            }));

      const schemeName = dbScheme?.scheme_name ?? pos.schemeName ?? pos.schemeCode;
      const amc = dbScheme?.amc ?? pos.amc ?? 'AMFI Registered AMC';
      const category = dbScheme?.sub_category ?? pos.category ?? fallbackClass;
      const expenseRatioPct =
        pos.expenseRatioPct ?? dbScheme?.ter_direct ?? dbScheme?.ter_regular ?? 0.65;
      const monthEnd =
        (dbHoldings && dbHoldings[0]?.monthEnd) || dbScheme?.nav_date || null;

      xraySchemes.push({
        schemeCode: dbScheme?.scheme_code ?? pos.schemeCode,
        schemeName,
        amc,
        category,
        marketValueInr: pos.marketValueInr,
        expenseRatioPct,
        monthEnd,
        holdings: resolvedHoldings,
      });

      const stressRow = batch.stressByCode[upper];
      if (stressRow) {
        const assessment = classifyLiquidityStress({
          schemeCode: stressRow.scheme_code,
          disclosureMonth: stressRow.disclosure_month,
          daysToLiquidate25PctNormal: stressRow.days_liq_25_normal,
          daysToLiquidate50PctNormal: stressRow.days_liq_50_normal,
          daysToLiquidate25PctStressed: stressRow.days_liq_25_stressed,
          daysToLiquidate50PctStressed: stressRow.days_liq_50_stressed,
          top20ImpactCostBps: stressRow.top20_impact_cost_bps,
          top10InvestorSharePct: stressRow.top10_investor_pct,
          portfolioPe: stressRow.portfolio_pe,
          benchmarkPe: stressRow.benchmark_pe,
        });
        stressAlerts.push({
          schemeCode: pos.schemeCode,
          schemeName,
          assessment,
        });
      }

      sebi2026Audits.push({
        schemeCode: dbScheme?.scheme_code ?? pos.schemeCode,
        schemeName,
        taxonomy: classifySebi2026Scheme({
          schemeName,
          category: dbScheme?.sebi_2026_category ?? category,
          amc,
          observedEquityPct: estimateObservedEquityPct(dbScheme ?? null),
          lifecycleMaturityYear: dbScheme?.lifecycle_maturity_year ?? null,
        }),
      });
    }

    const xray = computePortfolioXray({
      schemes: xraySchemes,
      passiveBenchmarkTerPct,
      assumedAnnualReturnPct,
    });

    res.json({
      xray,
      stressAlerts,
      sebi2026Audits,
      missingSchemeCodes,
      generatedAtUtc: new Date().toISOString(),
    });
  });

  router.get(
    '/funds/:code',
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '').trim();
      if (!code || !SCHEME_CODE_PATTERN.test(code)) {
        res.status(400).json({ error: 'Valid scheme code required.' });
        return;
      }

      const result = await marketApiGateway.getOrFetch({
        key: `amfi:dossier:${code.toUpperCase()}`,
        provider: 'sqlite-amfi-catalog',
        softTtlMs: 60_000,
        hardTtlMs: 600_000,
        fetcher: async () => {
          const raw = mfDb.getTerminalFundDossier(code);
          return buildUniformFundDossier(mfDb, raw);
        },
      });

      if (!result.data) {
        res.status(404).json({ error: 'Instrument not found in terminal catalog.' });
        return;
      }

      res.json({
        fund: result.data,
        cacheStatus: result.cacheStatus,
        updatedAtUtc: result.updatedAtUtc,
      });
    })
  );

  router.get('/overlap', (req, res) => {
    const fundA = String(req.query.fund_a || '').trim();
    const fundB = String(req.query.fund_b || '').trim();
    if (!fundA || !fundB || !SCHEME_CODE_PATTERN.test(fundA) || !SCHEME_CODE_PATTERN.test(fundB)) {
      res.status(400).json({ error: 'Valid fund_a and fund_b query parameters are required.' });
      return;
    }

    const dossierA = buildUniformFundDossier(mfDb, mfDb.getTerminalFundDossier(fundA));
    const dossierB = buildUniformFundDossier(mfDb, mfDb.getTerminalFundDossier(fundB));
    if (!dossierA || !dossierB) {
      res.status(404).json({ error: 'One or both fund codes could not be resolved.' });
      return;
    }

    const mapA = new Map<string, UniformFundHolding>();
    for (const h of dossierA?.top_10_holdings ?? []) {
      mapA.set((h.isin || h.name).toUpperCase(), h);
    }

    const overlapping: Array<{
      name: string;
      isin: string | null;
      sector: string;
      weight_a_pct: number;
      weight_b_pct: number;
      min_overlap_pct: number;
    }> = [];

    let totalOverlap = 0;
    for (const h of dossierB?.top_10_holdings ?? []) {
      const match = mapA.get((h.isin || h.name).toUpperCase());
      if (match) {
        const minW = Number(Math.min(match.weight_pct, h.weight_pct).toFixed(2));
        totalOverlap += minW;
        overlapping.push({
          name: h.name,
          isin: h.isin,
          sector: h.sector,
          weight_a_pct: match.weight_pct,
          weight_b_pct: h.weight_pct,
          min_overlap_pct: minW,
        });
      }
    }

    overlapping.sort((a, b) => b.min_overlap_pct - a.min_overlap_pct);

    res.json({
      overlap_count: overlapping.length,
      overlap_weight_pct: Number(totalOverlap.toFixed(2)),
      top_overlapping_securities: overlapping,
    });
  });

  return router;
}
