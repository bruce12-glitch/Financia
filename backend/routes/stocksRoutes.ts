import { type NextFunction, type Request, type Response, Router } from 'express';
import { INITIAL_STOCKS } from '../../frontend/data/marketData.ts';
import { SUPERCHART_INSTRUMENTS } from '../../frontend/data/tradingViewData.ts';
import { parseBinanceKlines, parseSecCompanyFacts } from '../../frontend/utils/liveDataParsers.ts';
import {
  buildMultiTickerComparisonSeries,
  calculateBollingerBands,
  calculateRSISeries,
  calculateSMA,
  getEffectiveRSIPeriod,
  getSeriesForTimeframe,
  summarizeRSIZone,
  synthesizeCustomTickerReport,
  validateTickerInput,
} from '../../frontend/utils/stockEngine.ts';
import { SCREENER_FUNDS } from '../../frontend/utils/screenerEngine.ts';
import {
  buildTerminalSuggestions,
  type TerminalSuggestionFilter,
} from '../../frontend/utils/terminalSearchEngine.ts';
import { isGeminiConfigured } from '../services/geminiService.ts';
import {
  enrichStockQuote,
  fetchAlpacaQuote,
  fetchAlphaVantageStock,
  fetchAmfiSchemeHistory,
  fetchAmfiSchemeLatest,
  fetchMfnavCategories,
  fetchMfnavDateLatest,
  fetchMfnavFundRaw,
  fetchMfnavNavSeriesRaw,
  fetchSecCompanyFacts,
  fetchWithTimeout,
  listAmfiSchemes,
  resolveSecCompanyMeta,
  searchAmfiSchemes,
  searchMfnavFunds,
} from '../services/marketDataService.ts';
import {
  fetchApiNinjasEtfList,
  fetchCombinedEtfDossier,
  fetchFmpEndpoint,
  fetchTreasuryYieldCurve,
  searchApiNinjasEtfs,
} from '../services/etfFmpService.ts';
import { getNavDatabase, NavDatabaseService } from '../services/navDatabaseService.ts';
import { FinanciaMutualFundDatabase } from '../catalog/database.ts';
import { buildUniformFundDossier } from '../catalog/v1Routes.ts';
import { sendCachedJson } from '../middleware/securityMiddleware.ts';
import { marketApiGateway } from '../services/apiGatewayCache.ts';

const VALID_TIMEFRAMES = new Set(['1D', '1W', '1M', '4M', '1Y']);
type SupportedTimeframe = '1D' | '1W' | '1M' | '4M' | '1Y';

function normalizeTimeframe(raw: unknown): SupportedTimeframe {
  const candidate = String(raw || '4M').trim().toUpperCase();
  return VALID_TIMEFRAMES.has(candidate) ? (candidate as SupportedTimeframe) : '4M';
}

function parseBoundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

const VALID_KLINE_INTERVALS = new Set([
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '6h',
  '8h',
  '12h',
  '1d',
  '3d',
  '1w',
  '1M',
]);

const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };

export function createStocksRouter(
  navDbOverride?: NavDatabaseService | null,
  mfDb?: FinanciaMutualFundDatabase | null
): Router {
  const router = Router();
  const resolveNavDb = (): NavDatabaseService | null => navDbOverride ?? getNavDatabase();

  router.get('/health', (_req, res) => {
    const configuredKeys = {
      twelveData: Boolean(process.env.TWELVE_DATA_API_KEY),
      marketstack: Boolean(process.env.MARKETSTACK_API_KEY),
      finnhub: Boolean(process.env.FINNHUB_API_KEY),
      alphaVantage: Boolean(process.env.ALPHA_VANTAGE_API_KEY),
      apiNinjas: Boolean(process.env.API_NINJAS_KEY),
      fmp: Boolean(process.env.FMP_API_KEY),
      alpaca: Boolean(process.env.ALPACA_API_KEY && process.env.ALPACA_API_SECRET),
      customMarketApi: Boolean(process.env.MARKET_DATA_API_KEY && process.env.MARKET_DATA_BASE_URL),
      forexApi: Boolean(process.env.FOREX_API_KEY),
      newsApi: Boolean(process.env.NEWS_API_KEY),
      gemini: isGeminiConfigured(),
    };

    const zeroKeyEndpoints = {
      mfnavAnalyticsApi: true,
      amfiMutualFundNavApi: true,
      amfiSchemeSearch: true,
      binanceSpotGoldRestAndWs: true,
      bullionAndEtfEngine: true,
    };

    const navDbStatus = resolveNavDb()?.getStatus() ?? null;

    res.json({
      status: 'ok',
      service: 'Financia Mutual Funds, Gold, Debt & ETF API',
      assetPillars: ['Mutual Funds', 'Gold & Bullion', 'Debt Funds', 'ETFs'],
      mode: Object.values(configuredKeys).some(Boolean)
        ? 'live-upstream-configured'
        : 'plug-and-play-public-feeds',
      persistence: 'sqlite-wal',
      navDatabase: navDbStatus
        ? {
            connected: navDbStatus.connected,
            mode: navDbStatus.mode,
            totalRows: navDbStatus.totalRows,
            distinctSchemes: navDbStatus.distinctSchemes,
            earliestDate: navDbStatus.earliestDate,
            latestDate: navDbStatus.latestDate,
          }
        : { connected: false, mode: 'unconfigured', totalRows: 0, distinctSchemes: 0 },
      geminiConfigured: configuredKeys.gemini,
      zeroKeyEndpoints,
      configuredKeys,
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/quote/:symbol', asyncHandler(async (req, res) => {
    const symbol = String(req.params.symbol || 'GOLDBEES').trim().toUpperCase();
    if (!/^[A-Z0-9.^-]{1,14}$/.test(symbol)) {
      res.status(400).json({ error: 'Invalid symbol format.' });
      return;
    }

    if (process.env.FINNHUB_API_KEY) {
      try {
        const fhRes = await fetchWithTimeout(
          `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(
            symbol
          )}&token=${encodeURIComponent(process.env.FINNHUB_API_KEY)}`
        );
        if (fhRes.ok) {
          const data = (await fhRes.json()) as { c?: number };
          if (typeof data.c === 'number' && data.c > 0) {
            res.json({ provider: 'finnhub', isFallback: false, symbol, ...data });
            return;
          }
        }
      } catch {
        // Fallback cleanly
      }
    }

    const fallback = synthesizeCustomTickerReport(symbol, INITIAL_STOCKS);
    const alpacaQuote = await fetchAlpacaQuote(symbol, fallback);
    if (alpacaQuote) {
      res.json({
        provider: 'alpaca',
        isFallback: false,
        symbol,
        c: alpacaQuote.price,
        d: alpacaQuote.change,
        dp: alpacaQuote.changePercent,
      });
      return;
    }

    const avQuote = await fetchAlphaVantageStock(symbol, fallback);
    if (avQuote) {
      res.json({
        provider: 'alpha-vantage',
        isFallback: false,
        symbol,
        c: avQuote.price,
        d: avQuote.change,
        dp: avQuote.changePercent,
      });
      return;
    }

    res.json({
      provider: 'unconfigured-baseline',
      source: 'unconfigured-baseline',
      isFallback: true,
      symbol,
      c: fallback.price,
      d: fallback.change,
      dp: fallback.changePercent,
    });
  }));

  const handleGoldKlines = async (req: Request, res: Response) => {
    const symbol = String(req.query.symbol || 'PAXGUSDT')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (!symbol || symbol.length < 3 || symbol.length > 16) {
      res.status(400).json({ error: 'Invalid bullion klines symbol parameter.' });
      return;
    }
    const rawInterval = String(req.query.interval || '1h').trim();
    if (!VALID_KLINE_INTERVALS.has(rawInterval)) {
      res.status(400).json({ error: 'Unsupported kline interval.' });
      return;
    }
    const interval = rawInterval;
    const limit = parseBoundedInt(req.query.limit, 24, 8, 1000);

    try {
      const binanceRes = await fetchWithTimeout(
        `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(
          symbol
        )}&interval=${encodeURIComponent(interval)}&limit=${limit}`
      );
      if (binanceRes.ok) {
        const rawRows = await binanceRes.json();
        const candles = parseBinanceKlines(rawRows);
        if (candles.length > 0) {
          res.json({
            source: 'binance-spot-gold-rest',
            symbol,
            interval,
            candles,
          });
          return;
        }
      }
    } catch {
      // Fallback cleanly
    }

    const goldFallback =
      SUPERCHART_INSTRUMENTS.find((item) => item.symbol === 'PAXGUSDT' || item.symbol === 'GOLDBEES') ||
      SUPERCHART_INSTRUMENTS[0];
    res.json({
      source: 'unconfigured-baseline',
      isFallback: true,
      symbol,
      interval,
      candles: goldFallback.candles,
    });
  };

  router.get('/gold/klines', asyncHandler(handleGoldKlines));
  router.get('/crypto/klines', asyncHandler(handleGoldKlines));

  router.get('/sec/company/:ticker', asyncHandler(async (req, res) => {
    const ticker = String(req.params.ticker || 'GLD').trim().toUpperCase();
    const check = validateTickerInput(ticker);
    if (!check.valid) {
      res.status(400).json({ error: check.error || 'Invalid SEC ticker format.' });
      return;
    }
    const meta = await resolveSecCompanyMeta(check.normalized);
    if (!meta) {
      res.status(404).json({ error: `No SEC CIK mapping found for ${check.normalized}` });
      return;
    }

    const factsPayload = await fetchSecCompanyFacts(meta.cik);
    const base = synthesizeCustomTickerReport(check.normalized, INITIAL_STOCKS);
    const enriched = factsPayload
      ? parseSecCompanyFacts(factsPayload, meta.cik, meta.title, base)
      : { ...base, cik: meta.cik, name: meta.title };

    res.json({
      source: factsPayload ? 'sec-edgar-xbrl' : 'sec-edgar-cik',
      ticker: check.normalized,
      cik: meta.cik,
      title: meta.title,
      edgarUrl: `https://www.sec.gov/edgar/browse/?CIK=${meta.cik}`,
      quarterlyFinancials: enriched.report.financial_charts.financial_performance_4q,
    });
  }));

  const handleAnalyze = async (req: Request, res: Response) => {
    const rawTicker = String(req.query.ticker || 'QQQ').trim().toUpperCase();
    const check = validateTickerInput(rawTicker);
    if (!check.valid) {
      res.status(400).json({ error: check.error || 'Invalid symbol format.' });
      return;
    }

    const enrichedResult = await enrichStockQuote(check.normalized);
    let { stock, source } = enrichedResult;
    let isFallback = enrichedResult.isFallback;
    const db = resolveNavDb();
    let navDbDetail = null;
    let navDbHistory = null;
    let terminalDbFund = null;

    if (db && db.isConnected()) {
      const detail = db.getSchemeDetail(check.normalized);
      if (detail) {
        navDbDetail = detail;
        navDbHistory = db.getSchemeHistory(check.normalized, { page: 1, pageSize: 60 });
      }
    }

    if (mfDb) {
      const rawDossier = mfDb.getTerminalFundDossier(check.normalized);
      const uniform = buildUniformFundDossier(mfDb, rawDossier);
      if (uniform) {
        terminalDbFund = uniform;
        const navPrice = uniform.nav > 0 ? Number(uniform.nav.toFixed(2)) : stock.price;
        const hay = `${uniform.instrument_type} ${uniform.asset_class} ${uniform.sub_category} ${uniform.scheme_name}`.toLowerCase();
        const mappedSector: 'Mutual Funds' | 'Gold & Bullion' | 'Debt Funds' | 'ETFs' =
          hay.includes('gold') || hay.includes('silver') || hay.includes('bullion')
            ? 'Gold & Bullion'
            : uniform.instrument_type === 'ETF'
              ? 'ETFs'
              : hay.includes('debt') || hay.includes('gilt') || hay.includes('liquid') || hay.includes('bond')
                ? 'Debt Funds'
                : 'Mutual Funds';
        stock = {
          ...stock,
          ticker: check.normalized || uniform.scheme_code,
          amfiSchemeCode: uniform.scheme_code,
          name: uniform.scheme_name,
          sector: mappedSector,
          price: navPrice,
          currencyUnit: 'INR',
          dataSource: 'Financia SQLite AMFI Catalog',
        };
        source = 'sqlite-terminal-catalog';
        isFallback = false;
      }
    }

    res.json({
      source,
      isFallback,
      stock,
      navDbDetail,
      navDbHistory,
      terminalDbFund,
    });
  };

  router.get('/funds/analyze', asyncHandler(handleAnalyze));
  router.get('/stocks/analyze', asyncHandler(handleAnalyze));

  // Batch live AMFI Mark-to-Market NAV resolver across 11,500+ SQLite schemes + nav_master + core screener catalog
  router.post('/funds/batch-nav', (req, res) => {
    const body = (req.body || {}) as { codes?: unknown; isins?: unknown };
    const rawCodes = body.codes;
    if (!Array.isArray(rawCodes) || rawCodes.length === 0) {
      res.status(400).json({ error: 'Provide a non-empty codes array (up to 100 scheme codes or tickers).' });
      return;
    }
    if (rawCodes.length > 100) {
      res.status(400).json({ error: 'Batch NAV lookup supports up to 100 scheme codes per request.' });
      return;
    }

    const ISIN_RE = /^IN[A-Z0-9]{10}$/;
    const isinMap = new Map<string, string>();
    if (body.isins && typeof body.isins === 'object' && !Array.isArray(body.isins)) {
      for (const [k, v] of Object.entries(body.isins as Record<string, unknown>)) {
        if (typeof v === 'string') {
          const cleanIsin = v.trim().toUpperCase();
          if (ISIN_RE.test(cleanIsin)) {
            isinMap.set(k.trim().toUpperCase(), cleanIsin);
          }
        }
      }
    }

    const CODE_RE = /^[A-Za-z0-9._-]{1,32}$/;
    const uniqueCodes: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawCodes) {
      if (typeof raw !== 'string') continue;
      const code = raw.trim().toUpperCase();
      if (!code || !CODE_RE.test(code) || seen.has(code)) continue;
      seen.add(code);
      uniqueCodes.push(code);
    }

    if (uniqueCodes.length === 0) {
      res.status(400).json({ error: 'No valid scheme codes or tickers provided.' });
      return;
    }

    const db = resolveNavDb();
    const navs: Record<
      string,
      {
        nav: number;
        navDate: string | null;
        schemeName: string;
        schemeCode: string;
        source: 'amfi-sqlite' | 'nav-master' | 'catalog';
      }
    > = {};

    const screenerByCode = new Map<string, (typeof SCREENER_FUNDS)[number]>();
    for (const f of SCREENER_FUNDS) {
      screenerByCode.set(f.symbol.toUpperCase(), f);
      if (f.amfiCode) screenerByCode.set(f.amfiCode.toUpperCase(), f);
    }

    for (const code of uniqueCodes) {
      // 1. Primary: 11,500+ AMFI SQLite terminal catalog (exact scheme_code, ticker alias, or exact 12-char ISIN — never fuzzy name match)
      if (mfDb) {
        const exactIsin = isinMap.get(code) ?? null;
        const dossier =
          mfDb.getExactTerminalFund(code) ??
          (exactIsin ? mfDb.findSchemeByIsinOrName(exactIsin, null) : null);
        if (dossier && Number.isFinite(dossier.nav) && dossier.nav > 0) {
          navs[code] = {
            nav: Number(dossier.nav.toFixed(4)),
            navDate: dossier.nav_date || null,
            schemeName: dossier.scheme_name,
            schemeCode: dossier.scheme_code,
            source: 'amfi-sqlite',
          };
          continue;
        }
      }

      // 2. Secondary: SQLite nav_master database
      if (db && db.isConnected()) {
        const detail = db.getSchemeDetail(code);
        if (detail && Number.isFinite(detail.latest_nav) && detail.latest_nav > 0) {
          navs[code] = {
            nav: Number(detail.latest_nav.toFixed(4)),
            navDate: detail.latest_date || null,
            schemeName: detail.scheme_name,
            schemeCode: String(detail.scheme_code),
            source: 'nav-master',
          };
          continue;
        }
      }

      // 3. Fallback: Core curated screener catalog
      const catalogFund = screenerByCode.get(code);
      if (catalogFund && Number.isFinite(catalogFund.price) && catalogFund.price > 0) {
        navs[code] = {
          nav: Number(catalogFund.price.toFixed(4)),
          navDate: null,
          schemeName: catalogFund.name,
          schemeCode: catalogFund.symbol,
          source: 'catalog',
        };
      }
    }

    res.json({
      navs,
      requestedCount: uniqueCodes.length,
      resolvedCount: Object.keys(navs).length,
      asOfUtc: new Date().toISOString(),
    });
  });

  // Unified Fund Terminal database autocomplete suggestions (Core 20 ETFs/MFs + SQLite mfDb catalog + SQLite nav_master schemes)
  router.get('/terminal/suggest', (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const rawFilter = typeof req.query.filter === 'string' ? req.query.filter : 'ALL';
    const validFilters = new Set<TerminalSuggestionFilter>(['ALL', 'ETF', 'Mutual Fund', 'SQLITE_DB']);
    const filter: TerminalSuggestionFilter = validFilters.has(rawFilter as TerminalSuggestionFilter)
      ? (rawFilter as TerminalSuggestionFilter)
      : 'ALL';
    const limit = parseBoundedInt(req.query.limit, 24, 1, 60);

    const db = resolveNavDb();
    const navDbSchemes =
      db && db.isConnected()
        ? query.trim()
          ? db.searchSchemes(query, Math.max(25, limit))
          : db.listSchemes(100, 0)
        : [];

    const v1CatalogItems =
      mfDb && filter !== 'SQLITE_DB'
        ? mfDb
            .searchTerminalFunds({
              q: query.trim() || undefined,
              instrumentType:
                filter === 'ETF' ? 'ETF' : filter === 'Mutual Fund' ? 'Mutual Fund' : undefined,
              activeOnly: true,
              limit: Math.max(24, limit),
            })
            .map((row) => ({
              scheme_code: row.scheme_code,
              isin: row.isin,
              scheme_name: row.scheme_name,
              amc: row.amc,
              instrument_type: row.instrument_type,
              asset_class: row.asset_class,
              sub_category: row.sub_category,
              plan_type: row.plan_type,
              option_type: row.option_type,
              nav: row.nav,
              nav_date: row.nav_date,
              is_active: row.is_active,
              fund_aum_cr: row.fund_aum_cr,
              ter_direct: row.ter_direct,
              ter_regular: row.ter_regular,
              riskometer: row.riskometer,
              cagr_1y: row.cagr_1y ?? null,
              cagr_3y: row.cagr_3y ?? null,
              cagr_5y: row.cagr_5y ?? null,
              benchmark_3y: row.benchmark_3y ?? null,
              sharpe: row.sharpe ?? null,
              max_drawdown: row.max_drawdown ?? null,
              hygiene_status: row.hygiene_status,
              hygiene_reason: row.hygiene_reason,
              latest_nav_date: row.latest_nav_date,
              business_days_stale: row.business_days_stale,
            }))
        : [];

    const suggestions = buildTerminalSuggestions({
      query,
      catalogFunds: SCREENER_FUNDS,
      navDbSchemes,
      v1CatalogItems,
      filter,
      limit,
    });

    res.json({
      source: mfDb
        ? db && db.isConnected()
          ? 'catalog+sqlite-mfdb+nav-master'
          : 'catalog+sqlite-mfdb'
        : db && db.isConnected()
          ? 'catalog+sqlite-nav-master'
          : 'catalog-only',
      query,
      filter,
      totalCatalog: SCREENER_FUNDS.length,
      totalNavDb: navDbSchemes.length,
      totalTerminalCatalog: v1CatalogItems.length,
      suggestions,
    });
  });

  const handleTechnicals = async (req: Request, res: Response) => {
    const check = validateTickerInput(String(req.params.ticker || 'GOLDBEES'));
    if (!check.valid) {
      res.status(400).json({ error: check.error || 'Invalid symbol format.' });
      return;
    }

    const timeframe = normalizeTimeframe(req.query.timeframe);
    const requestedRsi = parseBoundedInt(req.query.rsiPeriod, 14, 2, 28);
    const smaPeriod = parseBoundedInt(req.query.smaPeriod, 5, 2, 20);

    const { stock, source, isFallback } = await enrichStockQuote(check.normalized);
    const series = getSeriesForTimeframe(stock.report.financial_charts.stock_price_4m, timeframe);
    const closes = series.map((pt) => pt.price);

    const effectiveSma = Math.min(smaPeriod, Math.max(2, closes.length - 1));
    const effectiveRsiPeriod = getEffectiveRSIPeriod(closes.length, requestedRsi);
    const sma = calculateSMA(closes, effectiveSma);
    const bollinger = calculateBollingerBands(closes, effectiveSma, 2);
    const rsi = calculateRSISeries(closes, effectiveRsiPeriod);

    const latestRsi = rsi.length > 0 ? rsi[rsi.length - 1] : null;
    const rsiZone = summarizeRSIZone(latestRsi);

    res.json({
      source,
      isFallback,
      ticker: stock.ticker,
      name: stock.name,
      assetClass: stock.assetClass || stock.sector,
      currencyUnit: stock.currencyUnit || 'USD',
      spotPrice: stock.price,
      timeframe,
      requestedRsiPeriod: requestedRsi,
      effectiveRsiPeriod,
      smaPeriod: effectiveSma,
      latestRsi,
      rsiZone,
      points: series.map((pt, idx) => ({
        date: pt.date,
        price: pt.price,
        volume: pt.volume,
        sma: sma[idx] ?? null,
        bollingerUpper: bollinger[idx]?.upper ?? null,
        bollingerMiddle: bollinger[idx]?.middle ?? null,
        bollingerLower: bollinger[idx]?.lower ?? null,
        rsi: rsi[idx] ?? null,
      })),
    });
  };

  router.get('/funds/technicals/:ticker', asyncHandler(handleTechnicals));
  router.get('/stocks/technicals/:ticker', asyncHandler(handleTechnicals));

  const handleCompare = async (req: Request, res: Response) => {
    const primaryCheck = validateTickerInput(String(req.query.primary || 'GOLDBEES'));
    if (!primaryCheck.valid) {
      res.status(400).json({ error: primaryCheck.error || 'Invalid primary symbol.' });
      return;
    }

    const rawSecondary = String(req.query.secondary || '').trim();
    const secondarySymbols = rawSecondary
      ? Array.from(
          new Set(
            rawSecondary
              .split(',')
              .map((s) => s.trim().toUpperCase())
              .filter((s) => s && s !== primaryCheck.normalized && validateTickerInput(s).valid)
          )
        ).slice(0, 4)
      : [];

    const timeframe = normalizeTimeframe(req.query.timeframe);
    const requestedRsi = parseBoundedInt(req.query.rsiPeriod, 14, 2, 28);

    const [primaryResult, ...secondaryResults] = await Promise.all([
      enrichStockQuote(primaryCheck.normalized),
      ...secondarySymbols.map((sym) => enrichStockQuote(sym)),
    ]);

    const comparison = buildMultiTickerComparisonSeries(
      primaryResult.stock,
      secondaryResults.map((r) => r.stock),
      timeframe,
      requestedRsi
    );

    res.json({
      source: primaryResult.source,
      isFallback: primaryResult.isFallback,
      timeframe,
      requestedRsiPeriod: requestedRsi,
      comparison,
    });
  };

  router.get('/funds/compare', asyncHandler(handleCompare));
  router.get('/stocks/compare', asyncHandler(handleCompare));

  // Full AMFI Mutual Fund API (https://api.mfapi.in) Endpoints
  router.get('/mf/search', asyncHandler(async (req, res) => {
    const query = String(req.query.q || '').trim();
    const result = await searchAmfiSchemes(query);
    res.json({ ...result, results: result.schemes });
  }));

  router.get('/mf', asyncHandler(async (req, res) => {
    const limit = parseBoundedInt(req.query.limit, 50, 1, 200);
    const offset = parseBoundedInt(req.query.offset, 0, 0, 100_000);
    const result = await listAmfiSchemes(limit, offset);
    res.json(result);
  }));

  router.get('/mf/:schemeCode/latest', asyncHandler(async (req, res) => {
    const code = String(req.params.schemeCode || '').trim();
    if (!/^\d{4,8}$/.test(code)) {
      res.status(400).json({ error: 'Valid numeric AMFI scheme_code required (e.g., 125497).' });
      return;
    }
    const result = await fetchAmfiSchemeLatest(code);
    res.json(result);
  }));

  router.get('/mf/:schemeCode', asyncHandler(async (req, res) => {
    const code = String(req.params.schemeCode || '').trim();
    if (!/^\d{4,8}$/.test(code)) {
      res.status(400).json({ error: 'Valid numeric AMFI scheme_code required (e.g., 125497).' });
      return;
    }
    const result = await fetchAmfiSchemeHistory(code);
    res.json(result);
  }));

  // Local SQLite nav_master (DATABASE_PATH or dev ./amfi_nav_dev.db seeded from amfi_nav_dev.sql)
  router.get('/nav-master/status', (_req, res) => {
    const db = resolveNavDb();
    if (!db) {
      res.json({
        connected: false,
        mode: 'unconfigured',
        totalRows: 0,
        distinctSchemes: 0,
        earliestDate: null,
        latestDate: null,
        sources: [],
      });
      return;
    }
    const status = db.getStatus();
    res.json({
      connected: status.connected,
      mode: status.mode,
      seededFromSql: status.seededFromSql,
      totalRows: status.totalRows,
      distinctSchemes: status.distinctSchemes,
      earliestDate: status.earliestDate,
      latestDate: status.latestDate,
      sources: status.sources,
    });
  });

  router.get('/nav-master/schemes', (req, res) => {
    const db = resolveNavDb();
    if (!db || !db.isConnected()) {
      res.status(503).json({ error: 'SQLite nav_master database is not connected.' });
      return;
    }
    const limit = parseBoundedInt(req.query.limit, 50, 1, 250);
    const offset = parseBoundedInt(req.query.offset, 0, 0, 100_000);
    const schemes = db.listSchemes(limit, offset);
    const status = db.getStatus();
    res.json({
      source: 'sqlite-nav-master',
      totalSchemes: status.distinctSchemes,
      totalRows: status.totalRows,
      schemes,
    });
  });

  router.get('/nav-master/search', (req, res) => {
    const db = resolveNavDb();
    if (!db || !db.isConnected()) {
      res.status(503).json({ error: 'SQLite nav_master database is not connected.' });
      return;
    }
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = parseBoundedInt(req.query.limit, 25, 1, 100);
    const results = db.searchSchemes(query, limit);
    res.json({
      source: 'sqlite-nav-master',
      query,
      results,
    });
  });

  router.get('/nav-master/fund/:codeOrIsin', asyncHandler(async (req, res) => {
    const db = resolveNavDb();
    if (!db || !db.isConnected()) {
      res.status(503).json({ error: 'SQLite nav_master database is not connected.' });
      return;
    }
    const key = String(req.params.codeOrIsin || '').trim();
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(key)) {
      res.status(400).json({ error: 'Valid scheme_code or ISIN required.' });
      return;
    }
    const cached = await marketApiGateway.getOrFetch({
      key: `nav-master:fund:${key.toUpperCase()}`,
      provider: 'sqlite-nav-master',
      softTtlMs: 60_000,
      hardTtlMs: 600_000,
      fetcher: async () => db.getSchemeDetail(key),
    });
    if (!cached.data) {
      res.status(404).json({ error: `Scheme ${key} not found in SQLite nav_master.` });
      return;
    }
    sendCachedJson(req, res, {
      source: 'sqlite-nav-master',
      payload: cached.data,
    });
  }));

  router.get('/nav-master/nav/:codeOrIsin', asyncHandler(async (req, res) => {
    const db = resolveNavDb();
    if (!db || !db.isConnected()) {
      res.status(503).json({ error: 'SQLite nav_master database is not connected.' });
      return;
    }
    const key = String(req.params.codeOrIsin || '').trim();
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(key)) {
      res.status(400).json({ error: 'Valid scheme_code or ISIN required.' });
      return;
    }
    const startDate = typeof req.query.start_date === 'string' ? req.query.start_date : undefined;
    const endDate = typeof req.query.end_date === 'string' ? req.query.end_date : undefined;
    const page = parseBoundedInt(req.query.page, 1, 1, 1000);
    const pageSize = parseBoundedInt(req.query.page_size, 90, 1, 2000);
    const cached = await marketApiGateway.getOrFetch({
      key: `nav-master:nav:${key.toUpperCase()}:${startDate || ''}:${endDate || ''}:${page}:${pageSize}`,
      provider: 'sqlite-nav-master',
      softTtlMs: 60_000,
      hardTtlMs: 600_000,
      fetcher: async () => db.getSchemeHistory(key, { startDate, endDate, page, pageSize }),
    });
    if (!cached.data) {
      res.status(404).json({ error: `NAV history for ${key} not found in SQLite nav_master.` });
      return;
    }
    sendCachedJson(req, res, {
      source: 'sqlite-nav-master',
      payload: cached.data,
    });
  }));

  // mfnav.in AMFI Scheme, ISIN & Risk Analytics API (120 req/min zero-key)
  router.get('/mfnav/search', asyncHandler(async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q : undefined;
    const page = parseBoundedInt(req.query.page, 1, 1, 500);
    const pageSize = parseBoundedInt(req.query.page_size, 25, 1, 100);
    const result = await searchMfnavFunds({
      q: query,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      page,
      pageSize,
    });

    const db = resolveNavDb();
    if (page === 1 && query && db && db.isConnected()) {
      const localMatches = db.searchSchemes(query, 6);
      if (localMatches.length > 0 && Array.isArray(result.results)) {
        const seen = new Set(result.results.map((item: { scheme_code: number }) => item.scheme_code));
        const mappedLocal = localMatches
          .filter((row) => !seen.has(row.scheme_code))
          .map((row) => ({
            scheme_code: row.scheme_code,
            scheme_name: row.scheme_name,
            fund_house: `${row.source} (SQLite nav_master)`,
            scheme_category: row.source,
            sub_category: `${row.source} Long-Short`,
            isin: row.isin || undefined,
          }));
        const baseTotal =
          typeof (result as { total?: unknown }).total === 'number'
            ? ((result as { total?: number }).total ?? 0)
            : result.results.length;
        res.json({
          ...result,
          total: baseTotal + mappedLocal.length,
          results: [...mappedLocal, ...result.results],
        });
        return;
      }
    }

    res.json(result);
  }));

  router.get('/mfnav/categories', asyncHandler(async (_req, res) => {
    const result = await fetchMfnavCategories();
    res.json(result);
  }));

  router.get('/mfnav/date/latest', asyncHandler(async (_req, res) => {
    const result = await fetchMfnavDateLatest();
    res.json(result);
  }));

  router.get('/mfnav/nav/:codeOrIsin', asyncHandler(async (req, res) => {
    const key = String(req.params.codeOrIsin || '').trim();
    if (!/^[A-Za-z0-9]{1,16}$/.test(key)) {
      res.status(400).json({ error: 'Valid scheme_code or ISIN required (e.g., 100641 or INF200K01LJ4).' });
      return;
    }

    const page = parseBoundedInt(req.query.page, 1, 1, 1000);
    const pageSize = parseBoundedInt(req.query.page_size, 30, 1, 2000);

    const startDate = typeof req.query.start_date === 'string' ? req.query.start_date : undefined;
    const endDate = typeof req.query.end_date === 'string' ? req.query.end_date : undefined;
    const db = resolveNavDb();
    if (db && db.isConnected()) {
      const cachedLocal = await marketApiGateway.getOrFetch({
        key: `nav-master:nav:${key.toUpperCase()}:${startDate || ''}:${endDate || ''}:${page}:${pageSize}`,
        provider: 'sqlite-nav-master',
        softTtlMs: 60_000,
        hardTtlMs: 600_000,
        fetcher: async () => db.getSchemeHistory(key, { startDate, endDate, page, pageSize }),
      });
      if (cachedLocal.data) {
        sendCachedJson(req, res, { source: 'sqlite-nav-master', payload: cachedLocal.data });
        return;
      }
    }

    const result = await fetchMfnavNavSeriesRaw(key, {
      startDate,
      endDate,
      page,
      pageSize,
    });
    sendCachedJson(req, res, result);
  }));

  router.get('/mfnav/fund/:codeOrPlan/:option', asyncHandler(async (req, res) => {
    const plan = String(req.params.codeOrPlan || '').trim();
    const option = String(req.params.option || '').trim();
    if (!/^[A-Za-z0-9_-]{2,24}$/.test(plan) || !/^[A-Za-z0-9_-]{2,24}$/.test(option)) {
      res.status(400).json({ error: 'Invalid plan/option path parameters.' });
      return;
    }
    const result = await fetchMfnavFundRaw(`${encodeURIComponent(plan)}/${encodeURIComponent(option)}`);
    res.status(result.status).json({ source: result.source, payload: result.payload });
  }));

  router.get('/mfnav/fund/:codeOrIsin', asyncHandler(async (req, res) => {
    const key = String(req.params.codeOrIsin || '').trim();
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(key)) {
      res.status(400).json({ error: 'Valid scheme_code, ISIN, or plan required.' });
      return;
    }

    const db = resolveNavDb();
    if (db && db.isConnected()) {
      const localDetail = db.getSchemeDetail(key);
      if (localDetail) {
        const mfRecord =
          mfDb?.getExactTerminalFund(key) ??
          mfDb?.getExactTerminalFund(String(localDetail.scheme_code)) ??
          null;
        const history = db.getSchemeHistory(key, { page: 1, pageSize: 2000 });
        const ascPts = history ? [...history.data].reverse() : [];
        const computeWindowReturn = (daysBack: number): number | null => {
          if (ascPts.length < 2) return null;
          const latestPt = ascPts[ascPts.length - 1];
          const targetDate = new Date(Date.parse(`${latestPt.nav_date}T00:00:00Z`) - daysBack * 86400_000)
            .toISOString()
            .slice(0, 10);
          let anchor = null as (typeof ascPts)[number] | null;
          for (const pt of ascPts) {
            if (pt.nav_date <= targetDate) anchor = pt;
          }
          if (!anchor && ascPts.length > 0 && daysBack <= 35 && ascPts[0].nav_date > targetDate) {
            return null;
          }
          if (!anchor || anchor.nav <= 0) return null;
          return (latestPt.nav - anchor.nav) / anchor.nav;
        };
        const computeWindowCagr = (years: number): number | null => {
          if (ascPts.length < 200 * years) return null;
          const latestPt = ascPts[ascPts.length - 1];
          const targetDate = new Date(
            Date.parse(`${latestPt.nav_date}T00:00:00Z`) - Math.round(years * 365.25) * 86400_000
          )
            .toISOString()
            .slice(0, 10);
          let anchor = null as (typeof ascPts)[number] | null;
          for (const pt of ascPts) {
            if (pt.nav_date <= targetDate) anchor = pt;
          }
          if (!anchor || anchor.nav <= 0) return null;
          const actualYears =
            (Date.parse(`${latestPt.nav_date}T00:00:00Z`) -
              Date.parse(`${anchor.nav_date}T00:00:00Z`)) /
            (365.25 * 86400_000);
          if (actualYears < years * 0.85) return null;
          return Math.pow(latestPt.nav / anchor.nav, 1 / actualYears) - 1;
        };

        const cagr3y =
          mfRecord?.cagr_3y !== null && mfRecord?.cagr_3y !== undefined
            ? mfRecord.cagr_3y / 100
            : computeWindowCagr(3);
        const cagr5y =
          mfRecord?.cagr_5y !== null && mfRecord?.cagr_5y !== undefined
            ? mfRecord.cagr_5y / 100
            : computeWindowCagr(5);

        res.json({
          source: 'sqlite-nav-master',
          payload: {
            scheme_code: localDetail.scheme_code,
            scheme_name: localDetail.scheme_name,
            fund_house: mfRecord?.amc || `${localDetail.source} Desk`,
            scheme_category: mfRecord?.asset_class || localDetail.source,
            sub_category: mfRecord?.sub_category || 'Specialized Investment Fund',
            plan_type: localDetail.scheme_name.toLowerCase().includes('direct') ? 'Direct' : 'Regular',
            option_type: localDetail.scheme_name.toLowerCase().includes('idcw') ? 'IDCW' : 'Growth',
            isin: localDetail.isin,
            latest_nav: localDetail.latest_nav,
            latest_nav_date: localDetail.latest_date,
            latest_day_change_pct: localDetail.day_change_pct,
            last_updated: localDetail.latest_date,
            aum_crores: mfRecord?.fund_aum_cr ?? null,
            source: 'sqlite-nav-master',
            daily_metrics: {
              return_1d:
                localDetail.day_change_pct !== null ? localDetail.day_change_pct / 100 : null,
              return_1m: computeWindowReturn(30),
              return_3m: computeWindowReturn(90),
              cagr_1y: localDetail.cagr_1y_pct !== null ? localDetail.cagr_1y_pct / 100 : null,
              cagr_3y: cagr3y,
              cagr_5y: cagr5y,
              vol_3y:
                localDetail.annualized_volatility_pct !== null
                  ? localDetail.annualized_volatility_pct / 100
                  : null,
              max_dd_3y:
                localDetail.max_drawdown_pct !== null ? localDetail.max_drawdown_pct / 100 : null,
            },
          },
        });
        return;
      }
    }

    const result = await fetchMfnavFundRaw(encodeURIComponent(key));
    res.status(result.status).json({ source: result.source, payload: result.payload });
  }));

  // API Ninjas ETF API + FMP Stable ETF, Sovereign Yield Curve, Bullion & Macro Routes
  router.get('/etf/list', asyncHandler(async (req, res) => {
    const provider = String(req.query.provider || 'ninjas').toLowerCase();
    if (provider === 'fmp') {
      const fmpRes = await fetchFmpEndpoint('etf-list');
      res.json(fmpRes);
      return;
    }
    const offset = parseBoundedInt(req.query.offset, 0, 0, 100_000);
    const result = await fetchApiNinjasEtfList(offset);
    res.json(result);
  }));

  router.get('/etf/search', asyncHandler(async (req, res) => {
    const result = await searchApiNinjasEtfs({
      name: typeof req.query.name === 'string' ? req.query.name : undefined,
      min_aum: typeof req.query.min_aum === 'string' ? req.query.min_aum : undefined,
      max_aum: typeof req.query.max_aum === 'string' ? req.query.max_aum : undefined,
      min_expense_ratio: typeof req.query.min_expense_ratio === 'string' ? req.query.min_expense_ratio : undefined,
      max_expense_ratio: typeof req.query.max_expense_ratio === 'string' ? req.query.max_expense_ratio : undefined,
      holdings: typeof req.query.holdings === 'string' ? req.query.holdings : undefined,
      country: typeof req.query.country === 'string' ? req.query.country : undefined,
      offset: parseBoundedInt(req.query.offset, 0, 0, 100_000),
    });
    res.json(result);
  }));

  router.get('/etf/detail/:symbolOrIsin', asyncHandler(async (req, res) => {
    const sym = String(req.params.symbolOrIsin || 'GOLDBEES').trim().toUpperCase();
    if (!/^[A-Z0-9.^-]{1,16}$/.test(sym)) {
      res.status(400).json({ error: 'Invalid ETF ticker or ISIN.' });
      return;
    }
    const dossier = await fetchCombinedEtfDossier(sym);
    res.json(dossier);
  }));

  router.get('/etf/holdings/:symbol', asyncHandler(async (req, res) => {
    const sym = String(req.params.symbol || 'SPY').trim().toUpperCase();
    if (!/^[A-Z0-9.^-]{1,16}$/.test(sym)) {
      res.status(400).json({ error: 'Invalid ETF symbol.' });
      return;
    }
    const result = await fetchFmpEndpoint('etf/holdings', { symbol: sym });
    res.json({ symbol: sym, ...result });
  }));

  router.get('/etf/weightings/:symbol', asyncHandler(async (req, res) => {
    const sym = String(req.params.symbol || 'SPY').trim().toUpperCase();
    if (!/^[A-Z0-9.^-]{1,16}$/.test(sym)) {
      res.status(400).json({ error: 'Invalid ETF symbol.' });
      return;
    }
    const [sectors, countries] = await Promise.all([
      fetchFmpEndpoint('etf/sector-weightings', { symbol: sym }),
      fetchFmpEndpoint('etf/country-weightings', { symbol: sym }),
    ]);
    res.json({
      symbol: sym,
      sectorWeightings: sectors.data,
      countryWeightings: countries.data,
      source: sectors.source,
    });
  }));

  router.get('/fmp/isin/:isin', asyncHandler(async (req, res) => {
    const isin = String(req.params.isin || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{10,16}$/.test(isin)) {
      res.status(400).json({ error: 'Valid ISIN identifier required.' });
      return;
    }
    const result = await fetchFmpEndpoint('search-isin', { isin });
    res.json({ isin, ...result });
  }));

  router.get('/fmp/funds/disclosures', asyncHandler(async (req, res) => {
    const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    if (name) {
      if (name.length > 80 || !/^[A-Za-z0-9 .,'&()-]+$/.test(name)) {
        res.status(400).json({ error: 'Invalid fund holder search name.' });
        return;
      }
      const result = await fetchFmpEndpoint('funds/disclosure-holders-search', { name });
      res.json(result);
      return;
    }
    const symbol = String(req.query.symbol || 'GLD').trim().toUpperCase();
    const year = String(req.query.year || '2025').trim();
    const quarter = String(req.query.quarter || '4').trim();
    if (!/^[A-Z0-9.^-]{1,16}$/.test(symbol)) {
      res.status(400).json({ error: 'Invalid fund disclosure symbol.' });
      return;
    }
    const parsedYear = Number(year);
    if (!/^\d{4}$/.test(year) || parsedYear < 1990 || parsedYear > 2100) {
      res.status(400).json({ error: 'Invalid disclosure year (expected YYYY).' });
      return;
    }
    if (!/^[1-4]$/.test(quarter)) {
      res.status(400).json({ error: 'Invalid disclosure quarter (1-4).' });
      return;
    }
    const result = await fetchFmpEndpoint('funds/disclosure', { symbol, year, quarter });
    res.json({ symbol, year, quarter, ...result });
  }));

  router.get('/fmp/batch/etfs', asyncHandler(async (_req, res) => {
    res.json(await fetchFmpEndpoint('batch-etf-quotes'));
  }));

  router.get('/fmp/batch/mutual-funds', asyncHandler(async (_req, res) => {
    res.json(await fetchFmpEndpoint('batch-mutualfund-quotes'));
  }));

  router.get('/fmp/batch/commodities', asyncHandler(async (_req, res) => {
    res.json(await fetchFmpEndpoint('batch-commodity-quotes'));
  }));

  router.get('/fmp/batch/forex', asyncHandler(async (_req, res) => {
    res.json(await fetchFmpEndpoint('batch-forex-quotes', { short: 'true' }));
  }));

  router.get('/macro/treasury-rates', asyncHandler(async (_req, res) => {
    const curve = await fetchTreasuryYieldCurve();
    res.json(curve);
  }));

  router.get('/macro/indicators', asyncHandler(async (req, res) => {
    const name = String(req.query.name || 'CPI').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) {
      res.status(400).json({ error: 'Invalid macro indicator parameter.' });
      return;
    }
    const result = await fetchFmpEndpoint('economic-indicators', { name });
    res.json({ indicator: name, ...result });
  }));

  return router;
}

