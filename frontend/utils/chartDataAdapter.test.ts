import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptKlinesPayload,
  adaptNavHistoryPayload,
  buildExtendedDailySeries,
  isNavOnlyInstrument,
  normalizeBarDate,
  normalizeChartSeries,
  sliceBarsByTimeframe,
} from './chartDataAdapter.ts';

test('normalizeBarDate handles ISO, AMFI DD-MM-YYYY, and Unix timestamps', () => {
  assert.equal(normalizeBarDate('2026-03-15'), '2026-03-15');
  assert.equal(normalizeBarDate('15-03-2026'), '2026-03-15');
  assert.equal(normalizeBarDate('05/11/2025'), '2025-11-05');
  assert.equal(normalizeBarDate(1704067200000), '2024-01-01');
  assert.equal(normalizeBarDate(1704067200), '2024-01-01');
  assert.equal(normalizeBarDate('not-a-date'), null);
  assert.equal(normalizeBarDate(NaN), null);
});

test('normalizeChartSeries sorts ascending, deduplicates timestamps, and strips zero/NaN rows', () => {
  const dataset = normalizeChartSeries([
    { date: '2026-01-03', nav: 105.2 },
    { date: '2026-01-01', nav: 101.0 },
    { date: '2026-01-02', nav: 0 }, // zero stripped
    { date: '2026-01-02', nav: Number.NaN }, // NaN stripped
    { date: '2026-01-01', nav: 102.5 }, // duplicate overwrites
    { date: 'bad-date', nav: 99 },
  ]);

  assert.equal(dataset.kind, 'nav_only');
  assert.equal(dataset.hasVolume, false);
  assert.equal(dataset.bars.length, 2);
  assert.equal(dataset.bars[0].time, '2026-01-01');
  assert.equal(dataset.bars[0].close, 102.5);
  assert.equal(dataset.bars[1].time, '2026-01-03');
  assert.equal(dataset.bars[1].close, 105.2);
});

test('adaptKlinesPayload auto-detects ohlcv with volume and enforces high/low bounds', () => {
  const payload = {
    candles: [
      [1735862400000, '500', '512', '495', '508', '1200000'],
      [1735689600000, '490', '498', '486', '496', '950000'],
      [1735776000000, '496', '505', '492', '501', '1100000'],
    ],
  };

  const dataset = adaptKlinesPayload(payload);
  assert.equal(dataset.kind, 'ohlcv');
  assert.equal(dataset.hasVolume, true);
  assert.equal(dataset.bars.length, 3);
  assert.equal(dataset.bars[0].time, '2025-01-01');
  assert.equal(dataset.bars[2].time, '2025-01-03');
  assert.equal(dataset.bars[2].high, 512);
  assert.equal(dataset.bars[2].volume, 1200000);
});

test('adaptNavHistoryPayload forces nav_only and supports DD-MM-YYYY records', () => {
  const ds = adaptNavHistoryPayload({
    history: [
      { nav_date: '03-02-2026', nav: '88.45' },
      { nav_date: '02-02-2026', nav: '87.90' },
      { nav_date: '01-02-2026', nav: '87.10' },
    ],
  });
  assert.equal(ds.kind, 'nav_only');
  assert.equal(ds.bars.length, 3);
  assert.equal(ds.bars[0].time, '2026-02-01');
  assert.equal(ds.bars[2].close, 88.45);
});

test('isNavOnlyInstrument gates Indian Mutual Funds vs ETFs/Commodities', () => {
  assert.equal(isNavOnlyInstrument({ assetClass: 'Mutual Fund', amfiSchemeCode: '122639' }), true);
  assert.equal(isNavOnlyInstrument({ assetClass: 'ETF', sector: 'ETFs' }), false);
  assert.equal(isNavOnlyInstrument({ assetClass: 'Gold Bullion', sector: 'Gold & Bullion' }), false);
});

test('buildExtendedDailySeries and sliceBarsByTimeframe produce strictly ascending history', () => {
  const ds = buildExtendedDailySeries({
    symbol: 'QQQ',
    spotPrice: 514.2,
    annualReturnPct: 16,
    volatilityPct: 18,
    navOnly: false,
    totalDays: 300,
  });
  assert.equal(ds.kind, 'ohlcv');
  assert.equal(ds.bars.length, 300);
  for (let i = 1; i < ds.bars.length; i++) {
    assert.ok(ds.bars[i].time > ds.bars[i - 1].time, 'timestamps must be strictly ascending');
  }
  const oneMonth = sliceBarsByTimeframe(ds.bars, '1M');
  assert.ok(oneMonth.length >= 15 && oneMonth.length < ds.bars.length);
});

test('normalizeChartSeries handles Dec-to-Jan year-less dates, post-dedup OHLCV counts, and micro-scale prices', () => {
  const yearWrap = normalizeChartSeries([
    { date: 'Dec 10', nav: 100 },
    { date: 'Dec 20', nav: 101 },
    { date: 'Dec 29', nav: 102 },
    { date: 'Jan 02', nav: 103 },
  ]);
  assert.equal(yearWrap.bars.length, 4);
  assert.equal(yearWrap.bars[0].close, 100);
  assert.equal(yearWrap.bars[3].close, 103);
  assert.ok(yearWrap.bars[0].time < yearWrap.bars[1].time);
  assert.ok(yearWrap.bars[2].time < yearWrap.bars[3].time);

  // 2 distinct OHLC timestamps repeated must not be misclassified as full >=3 OHLCV
  const dupOhlc = normalizeChartSeries([
    { date: '2026-01-01', open: 100, high: 105, low: 99, close: 103 },
    { date: '2026-01-01', open: 100, high: 105, low: 99, close: 103 },
    { date: '2026-01-02', open: 103, high: 106, low: 101, close: 104 },
    { date: '2026-01-02', open: 103, high: 106, low: 101, close: 104 },
    { date: '2026-01-03', nav: 105 },
  ]);
  assert.equal(dupOhlc.kind, 'nav_only');

  const micro = buildExtendedDailySeries({
    symbol: 'MICRO',
    spotPrice: 0.004521,
    annualReturnPct: 12,
    volatilityPct: 20,
    navOnly: false,
    totalDays: 30,
  });
  for (const bar of micro.bars) {
    assert.ok(bar.low > 0 && bar.low <= bar.close && bar.close <= bar.high);
    assert.ok(bar.high < 0.05);
  }
});
