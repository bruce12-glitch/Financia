import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExtendedDailySeries } from './chartDataAdapter.ts';
import {
  buildMlExportFilename,
  buildMlFeatureDataset,
  formatMlDatasetCsv,
  formatMlDatasetJson,
  formatSafeCsvCell,
} from './mlDatasetExporter.ts';

test('nav_only Mutual Fund export emits null/empty for OHLCV-only features (atr_14, volume) and documents active features', () => {
  const mfDataset = buildExtendedDailySeries({
    symbol: '122639',
    spotPrice: 84.5,
    annualReturnPct: 16.5,
    volatilityPct: 13.0,
    navOnly: true,
    totalDays: 260,
  });

  const exported = buildMlFeatureDataset(
    mfDataset,
    {
      schemeCode: '122639',
      schemeName: 'Parag Parikh Flexi Cap Direct Growth',
      amc: 'PPFAS Mutual Fund',
      category: 'Flexi Cap',
      instrumentType: 'Mutual Fund',
      dataMode: 'nav_only',
    },
    { dropWarmupNaNs: false }
  );

  assert.equal(exported.metadata.dataMode, 'nav_only');
  assert.equal(exported.rowCount, mfDataset.bars.length);
  assert.ok(exported.columns.includes('nav'));
  assert.equal(exported.columns.includes('open'), false);
  assert.equal(exported.columns.includes('high'), false);
  assert.equal(exported.columns.includes('low'), false);
  assert.ok(exported.metadata.disabledOhlcvFeatures.includes('atr_14'));
  assert.ok(exported.metadata.disabledOhlcvFeatures.includes('volume'));
  assert.ok(exported.metadata.activeFeatures.includes('ema_200'));
  assert.ok(exported.metadata.activeFeatures.includes('rsi_14'));

  const lastRow = exported.rows[exported.rows.length - 1];
  assert.equal(lastRow.atr_14, null);
  assert.equal(lastRow.volume, null);
  assert.equal(typeof lastRow.ema_200, 'number');
  assert.equal(typeof lastRow.rsi_14, 'number');
  assert.equal(typeof lastRow.vol_20d_ann, 'number');
});

test('ohlcv ETF export includes open/high/low/close/volume and populates atr_14', () => {
  const etfDataset = buildExtendedDailySeries({
    symbol: 'GOLDBEES',
    spotPrice: 69.2,
    annualReturnPct: 14.2,
    volatilityPct: 15.5,
    navOnly: false,
    totalDays: 260,
  });

  const exported = buildMlFeatureDataset(
    etfDataset,
    {
      schemeCode: 'GOLDBEES',
      schemeName: 'Nippon India ETF Gold BeES',
      amc: 'Nippon India Mutual Fund',
      category: 'Gold & Bullion',
      instrumentType: 'ETF',
      dataMode: 'ohlcv',
    },
    { dropWarmupNaNs: true }
  );

  assert.equal(exported.metadata.dataMode, 'ohlcv');
  assert.deepEqual(exported.metadata.disabledOhlcvFeatures, []);
  assert.ok(exported.columns.includes('open'));
  assert.ok(exported.columns.includes('high'));
  assert.ok(exported.columns.includes('low'));
  assert.ok(exported.columns.includes('close'));
  assert.ok(exported.columns.includes('volume'));
  assert.ok(exported.rowCount > 0 && exported.rowCount < etfDataset.bars.length);

  // Every row after dropWarmupNaNs must have ema_200, rsi_14, macd, bb_upper, atr_14, vol_20d_ann populated
  for (const row of exported.rows) {
    assert.equal(typeof row.ema_200, 'number');
    assert.equal(typeof row.atr_14, 'number');
    assert.equal(typeof row.rsi_14, 'number');
    assert.equal(typeof row.macd_hist, 'number');
    assert.equal(typeof row.vol_20d_ann, 'number');
  }

  const jsonParsed = JSON.parse(formatMlDatasetJson(exported));
  assert.equal(jsonParsed.rowCount, exported.rowCount);
  assert.equal(jsonParsed.metadata.schemeCode, 'GOLDBEES');
});

test('CSV export neutralizes formula-injection payloads on metadata strings while leaving negative numeric returns untouched', () => {
  assert.equal(formatSafeCsvCell('=CMD|"/C calc"!A0', true), `"'=CMD|""/C calc""!A0"`);
  assert.equal(formatSafeCsvCell('+SUM(A1:A5)', true), `"'+SUM(A1:A5)"`);
  assert.equal(formatSafeCsvCell('-1+1', true), `"'-1+1"`);
  assert.equal(formatSafeCsvCell('@HYPERLINK("x")', true), `"'@HYPERLINK(""x"")"`);
  assert.equal(formatSafeCsvCell('\tFormula', true), `"'\tFormula"`);
  assert.equal(formatSafeCsvCell('\rFormula', true), `"'\rFormula"`);
  assert.equal(formatSafeCsvCell('  =CMD', true), `"'  =CMD"`);
  // Legitimate negative numbers must NEVER be prefixed with a single quote!
  assert.equal(formatSafeCsvCell(-0.0142, false), '-0.0142');
  assert.equal(formatSafeCsvCell(-12.45, false), '-12.45');

  const mfDataset = buildExtendedDailySeries({
    symbol: '120503',
    spotPrice: 95,
    annualReturnPct: -4,
    volatilityPct: 18,
    navOnly: true,
    totalDays: 60,
  });

  const exported = buildMlFeatureDataset(
    mfDataset,
    {
      schemeCode: '120503',
      schemeName: '=EVIL_FUND_NAME, "Direct"',
      amc: '+INJECTED_AMC',
      category: '@CAT',
      instrumentType: 'Mutual Fund',
      dataMode: 'nav_only',
    },
    { dropWarmupNaNs: false }
  );

  const csv = formatMlDatasetCsv(exported);
  const lines = csv.split('\r\n');
  assert.ok(lines.length === exported.rowCount + 1);
  // First data line must neutralize scheme_name, amc, category
  assert.ok(lines[1].includes(`"'=EVIL_FUND_NAME, ""Direct"""`));
  assert.ok(lines[1].includes(`"'+INJECTED_AMC"`));
  assert.ok(lines[1].includes(`"'@CAT"`));
  // Ensure at least one negative return or negative drawdown exists as raw unquoted float
  assert.ok(lines.slice(2).some((line) => /,-0\.\d+/.test(line)));
  assert.equal(buildMlExportFilename('122639', 'csv'), 'financia_122639_ml_features.csv');
  assert.equal(buildMlExportFilename('GOLDBEES', 'json'), 'financia_GOLDBEES_ml_features.json');
});
