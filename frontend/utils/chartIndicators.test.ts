import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateBollingerSeries,
  calculateEmaSeries,
  calculateMacdSeries,
  calculateRsiSeries,
} from './chartIndicators.ts';

function makeLinearBars(closes: number[]) {
  const baseMs = Date.UTC(2025, 0, 1);
  return closes.map((close, idx) => ({
    time: new Date(baseMs + idx * 86_400_000).toISOString().slice(0, 10),
    close,
  }));
}

test('calculateEmaSeries computes exact SMA seed and recursive EMA smoothing', () => {
  const bars = makeLinearBars([10, 11, 12, 13, 14, 15]);
  const ema3 = calculateEmaSeries(bars, 3);
  assert.equal(ema3.length, 4);
  // First value = SMA(10,11,12) = 11
  assert.equal(ema3[0].value, 11);
  // k = 2/(3+1) = 0.5 -> next = (13 - 11)*0.5 + 11 = 12
  assert.equal(ema3[1].value, 12);
  assert.equal(ema3[2].value, 13);
  assert.equal(ema3[3].value, 14);

  // Insufficient bars returns empty array
  assert.deepEqual(calculateEmaSeries(bars, 20), []);
});

test('calculateBollingerSeries maintains upper >= middle >= lower and matches exact std dev', () => {
  // Constant series => zero std dev => upper === middle === lower
  const flatBars = makeLinearBars(Array.from({ length: 25 }, () => 100));
  const flatBb = calculateBollingerSeries(flatBars, 20, 2);
  assert.equal(flatBb.middle.length, 6);
  assert.equal(flatBb.upper[0].value, 100);
  assert.equal(flatBb.middle[0].value, 100);
  assert.equal(flatBb.lower[0].value, 100);

  // Oscillating series => strictly separated bands
  const oscBars = makeLinearBars(
    Array.from({ length: 30 }, (_, i) => 100 + Math.sin(i * 0.7) * 8)
  );
  const bb = calculateBollingerSeries(oscBars, 20, 2);
  assert.equal(bb.upper.length, 11);
  for (let i = 0; i < bb.upper.length; i++) {
    assert.ok(bb.upper[i].value > bb.middle[i].value);
    assert.ok(bb.middle[i].value > bb.lower[i].value);
  }
});

test('calculateRsiSeries returns 100 on pure uptrend, 0 on pure downtrend, and bounded [0,100]', () => {
  const upBars = makeLinearBars(Array.from({ length: 25 }, (_, i) => 100 + i * 2));
  const rsiUp = calculateRsiSeries(upBars, 14);
  assert.equal(rsiUp.length, 11);
  assert.equal(rsiUp[0].value, 100);

  const downBars = makeLinearBars(Array.from({ length: 25 }, (_, i) => 200 - i * 2));
  const rsiDown = calculateRsiSeries(downBars, 14);
  assert.equal(rsiDown.length, 11);
  assert.equal(rsiDown[0].value, 0);

  const mixedBars = makeLinearBars(
    Array.from({ length: 50 }, (_, i) => 100 + Math.sin(i * 0.5) * 10 + i * 0.3)
  );
  const rsiMixed = calculateRsiSeries(mixedBars, 14);
  assert.equal(rsiMixed.length, 36);
  for (const pt of rsiMixed) {
    assert.ok(pt.value >= 0 && pt.value <= 100);
  }
});

test('calculateMacdSeries aligns macd, signal, and histogram arrays accurately', () => {
  const bars = makeLinearBars(
    Array.from({ length: 65 }, (_, i) => 100 + i * 0.8 + Math.sin(i * 0.4) * 5)
  );
  const res = calculateMacdSeries(bars, 12, 26, 9);
  assert.equal(res.macd.length, 65 - 26 + 1);
  assert.equal(res.signal.length, res.macd.length - 9 + 1);
  assert.equal(res.histogram.length, res.signal.length);

  // Verify histogram === macd - signal within floating precision
  const macdByTime = new Map(res.macd.map((p) => [p.time, p.value]));
  const sigByTime = new Map(res.signal.map((p) => [p.time, p.value]));
  for (const h of res.histogram) {
    const expected = Number(((macdByTime.get(h.time) ?? 0) - (sigByTime.get(h.time) ?? 0)).toFixed(4));
    assert.ok(Math.abs(h.value - expected) < 0.001);
  }
});
