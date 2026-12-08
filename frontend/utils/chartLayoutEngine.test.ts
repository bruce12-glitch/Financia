import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChartLayoutKey,
  MAX_DRAWINGS_PER_LAYOUT,
  validateChartLayoutInput,
} from './chartLayoutEngine.ts';

test('buildChartLayoutKey normalizes symbols deterministically and caps length', () => {
  assert.equal(buildChartLayoutKey('  qqq '), 'QQQ');
  assert.equal(buildChartLayoutKey('NSE:NIFTYBEES'), 'NSE:NIFTYBEES');
  assert.equal(buildChartLayoutKey('ppfas<script>'), 'PPFASSCRIPT');
  assert.equal(buildChartLayoutKey('A'.repeat(200)).length, 120);
});

test('validateChartLayoutInput accepts valid layouts and sanitizes drawing labels', () => {
  const res = validateChartLayoutInput({
    symbol: 'qqq',
    seriesType: 'candlestick',
    scaleMode: 'logarithmic',
    timeframe: '1Y',
    indicators: { ema20: true, rsi: true, macd: true },
    drawings: [
      {
        id: 'drw_trend_1',
        type: 'trendline',
        p1: { time: '2026-01-10', price: 480.25 },
        p2: { time: '2026-03-10', price: 520.75 },
        color: '#2563eb',
        label: 'Breakout\u0000 Line',
      },
      {
        id: 'drw_vert_1',
        type: 'vertical',
        p1: { time: '2026-02-01', price: 500 },
        color: 'invalid-color',
      },
    ],
  });

  assert.equal(res.valid, true);
  assert.ok(res.sanitized);
  assert.equal(res.sanitized.layoutKey, 'QQQ');
  assert.equal(res.sanitized.seriesType, 'candlestick');
  assert.equal(res.sanitized.drawings.length, 2);
  assert.equal(res.sanitized.drawings[0].label, 'Breakout Line');
  assert.equal(res.sanitized.drawings[1].color, '#2563eb');
});

test('validateChartLayoutInput rejects invalid symbols, bad coordinates, and >50 drawings', () => {
  assert.equal(validateChartLayoutInput({ symbol: '' }).valid, false);
  assert.equal(validateChartLayoutInput({ symbol: 'QQQ', seriesType: 'invalid' }).valid, false);
  assert.equal(
    validateChartLayoutInput({
      symbol: 'QQQ',
      drawings: [{ id: 'd1', type: 'trendline', p1: { time: '2026-01-01', price: -5 }, p2: { time: '2026-01-02', price: 10 }, color: '#2563eb' }],
    }).valid,
    false
  );

  const tooMany = Array.from({ length: MAX_DRAWINGS_PER_LAYOUT + 1 }, (_, i) => ({
    id: `drw_${i}`,
    type: 'vertical',
    p1: { time: '2026-01-01', price: 100 },
    color: '#2563eb',
  }));
  assert.equal(validateChartLayoutInput({ symbol: 'QQQ', drawings: tooMany }).valid, false);
});

test('validateChartLayoutInput rejects impossible calendar dates like Feb 31', () => {
  const res = validateChartLayoutInput({
    symbol: 'QQQ',
    drawings: [
      {
        id: 'd_invalid_date',
        type: 'vertical',
        p1: { time: '2026-02-31', price: 500 },
        color: '#2563eb',
      },
    ],
  });
  assert.equal(res.valid, false);
});
