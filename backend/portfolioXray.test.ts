import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'http';
import { FinanciaMutualFundDatabase } from './catalog/database.ts';
import { createV1Router } from './catalog/v1Routes.ts';

describe('Wave 6 API — POST /api/v1/portfolio/xray & GET /api/v1/funds/:code/stress-test', () => {
  let db: FinanciaMutualFundDatabase;
  let server: Server;
  let baseUrl = '';

  before(async () => {
    db = new FinanciaMutualFundDatabase(':memory:');
    db.seedFromScreenerUniverse();
    db.seedLiquidityStressDefaults();

    // Insert deterministic stress-test row for a Small Cap scheme and ensure a Large Cap / ETF has none
    db.upsertSchemeLiquidityStress({
      scheme_code: 'QUANTSC',
      disclosure_month: '2026-03',
      days_liq_25_normal: 11.0,
      days_liq_50_normal: 22.0,
      days_liq_25_stressed: 15.0,
      days_liq_50_stressed: 30.0,
      top20_impact_cost_bps: 86.5,
      top10_investor_pct: 4.1,
      portfolio_pe: 30.8,
      benchmark_pe: 29.8,
      updated_at: '2026-03-31T00:00:00.000Z',
    });

    const app = express();
    app.use(express.json());
    app.use('/api/v1', createV1Router(db, null));

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('rejects empty, >50 scheme, negative, and malformed X-Ray payloads with HTTP 400', async () => {
    const emptyRes = await fetch(`${baseUrl}/api/v1/portfolio/xray`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ positions: [] }),
    });
    assert.equal(emptyRes.status, 400);

    const tooMany = Array.from({ length: 51 }, (_, idx) => ({
      schemeCode: `FUND${idx}`,
      marketValueInr: 10000,
    }));
    const overLimitRes = await fetch(`${baseUrl}/api/v1/portfolio/xray`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ positions: tooMany }),
    });
    assert.equal(overLimitRes.status, 400);

    const negRes = await fetch(`${baseUrl}/api/v1/portfolio/xray`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        positions: [{ schemeCode: 'QUANTSC', marketValueInr: -5000 }],
      }),
    });
    assert.equal(negRes.status, 400);

    const badCodeRes = await fetch(`${baseUrl}/api/v1/portfolio/xray`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        positions: [{ schemeCode: 'DROP TABLE; --', marketValueInr: 50000 }],
      }),
    });
    assert.equal(badCodeRes.status, 400);
  });

  it('computes batched look-through Portfolio X-Ray with unscaled undisclosed weight and stress alerts', async () => {
    const res = await fetch(`${baseUrl}/api/v1/portfolio/xray`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        positions: [
          { schemeCode: 'PPFAS', marketValueInr: 600000, schemeName: 'Parag Parikh Flexi Cap', amc: 'PPFAS Mutual Fund', category: 'Flexi Cap' },
          { schemeCode: 'QUANTSC', marketValueInr: 400000, schemeName: 'Quant Small Cap Fund', amc: 'Quant Mutual Fund', category: 'Small Cap' },
        ],
        passiveBenchmarkTerPct: 0.15,
      }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      xray: {
        totalValueInr: number;
        schemeCount: number;
        disclosureCoveragePct: number;
        undisclosedPortfolioPct: number;
        topHoldings: Array<{ isin: string | null; effectiveWeightPct: number; contributingSchemesCount: number }>;
      };
      stressAlerts: Array<{ schemeCode: string; assessment: { tier: string } }>;
      sebi2026Audits: Array<{ schemeCode: string; taxonomy: { primaryCategory: string } }>;
    };

    assert.equal(data.xray.totalValueInr, 1000000);
    assert.equal(data.xray.schemeCount, 2);
    assert.ok(data.xray.topHoldings.length > 0);
    // Partial holdings must preserve honest undisclosed weight without rescaling to 100%
    assert.ok(data.xray.disclosureCoveragePct > 0 && data.xray.disclosureCoveragePct < 100);
    assert.ok(
      Math.abs(data.xray.disclosureCoveragePct + data.xray.undisclosedPortfolioPct - 100) < 0.05
    );
    assert.ok(data.stressAlerts.some((s) => s.schemeCode.toUpperCase() === 'QUANTSC'));
    assert.equal(data.sebi2026Audits.length, 2);
  });

  it('returns available: true for stress-tested scheme and available: false cleanly for ETF/non-filed scheme', async () => {
    const scRes = await fetch(`${baseUrl}/api/v1/funds/QUANTSC/stress-test`);
    assert.equal(scRes.status, 200);
    const scData = (await scRes.json()) as {
      available: boolean;
      stress: { daysToLiquidate50PctStressed: number } | null;
      assessment: { tier: string } | null;
      sebi2026: { primaryCategory: string };
    };
    assert.equal(scData.available, true);
    assert.equal(scData.stress?.daysToLiquidate50PctStressed, 30);
    assert.equal(scData.assessment?.tier, 'Elevated Illiquidity');
    assert.equal(scData.sebi2026.primaryCategory, 'Equity');

    const etfRes = await fetch(`${baseUrl}/api/v1/funds/NIFTYBEES/stress-test`);
    assert.equal(etfRes.status, 200);
    const etfData = (await etfRes.json()) as {
      available: boolean;
      stress: unknown;
      reason: string | null;
    };
    assert.equal(etfData.available, false);
    assert.equal(etfData.stress, null);
    assert.ok(typeof etfData.reason === 'string' && etfData.reason.length > 10);
  });

  it('preserves existing /api/v1/funds/search { items } contract', async () => {
    const res = await fetch(`${baseUrl}/api/v1/funds/search?q=Nifty&limit=5`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as { items: unknown[] };
    assert.ok(Array.isArray(data.items));
  });
});
