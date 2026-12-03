import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CURATED_SCREENER_PRESETS,
  SCREENER_AST_LIMITS,
  validateScreenerAst,
  validateScreenerPresetInput,
  type RuleGroup,
} from './screenerQueryAst.ts';

test('all 4 curated institutional starter presets pass shared AST validation', () => {
  assert.equal(CURATED_SCREENER_PRESETS.length, 4);
  for (const preset of CURATED_SCREENER_PRESETS) {
    const res = validateScreenerAst(preset.ast);
    assert.equal(res.valid, true, `Preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.predicateCount >= 1);
    assert.ok(res.maxDepthSeen <= SCREENER_AST_LIMITS.MAX_DEPTH);
  }
});

test('validates nested AND/OR groups with cross-field and above_pct operators', () => {
  const ast: RuleGroup = {
    id: 'root',
    combinator: 'OR',
    rules: [
      {
        id: 'g1',
        combinator: 'AND',
        rules: [
          { id: 'r1', field: 'ter_direct', operator: 'lt', value: 0.75 },
          { id: 'r2', field: 'cagr_3y', operator: 'field_gt', compareField: 'benchmark_3y' },
          {
            id: 'r3',
            field: 'cagr_3y',
            operator: 'above_pct',
            compareField: 'benchmark_3y',
            pctMultiplier: 1.05,
          },
          { id: 'r4', field: 'sharpe', operator: 'between', value: [0.8, 3.0] },
        ],
      },
      { id: 'r5', field: 'category', operator: 'in', value: ['Gold', 'Gold & Bullion'] },
    ],
  };

  const res = validateScreenerAst(ast);
  assert.equal(res.valid, true);
  assert.equal(res.predicateCount, 5);
  assert.equal(res.maxDepthSeen, 2);
});

test('enforces max nesting depth of 3', () => {
  const depth4: RuleGroup = {
    id: 'd1',
    combinator: 'AND',
    rules: [
      {
        id: 'd2',
        combinator: 'OR',
        rules: [
          {
            id: 'd3',
            combinator: 'AND',
            rules: [
              {
                id: 'd4',
                combinator: 'OR',
                rules: [{ id: 'r1', field: 'ter_direct', operator: 'lt', value: 1 }],
              },
            ],
          },
        ],
      },
    ],
  };

  const res = validateScreenerAst(depth4);
  assert.equal(res.valid, false);
  assert.match(res.error || '', /nesting depth/i);
});

test('enforces max 25 total predicates and max 50 IN list items', () => {
  const tooManyPredicates: RuleGroup = {
    id: 'root',
    combinator: 'AND',
    rules: Array.from({ length: 26 }, (_, i) => ({
      id: `r_${i}`,
      field: 'ter_direct',
      operator: 'lt',
      value: 1 + i * 0.01,
    })),
  };
  const predRes = validateScreenerAst(tooManyPredicates);
  assert.equal(predRes.valid, false);
  assert.match(predRes.error || '', /25/);

  const tooLongIn: RuleGroup = {
    id: 'root',
    combinator: 'AND',
    rules: [
      {
        id: 'r_in',
        field: 'amc',
        operator: 'in',
        value: Array.from({ length: 51 }, (_, i) => `AMC_${i}`),
      },
    ],
  };
  const inRes = validateScreenerAst(tooLongIn);
  assert.equal(inRes.valid, false);
  assert.match(inRes.error || '', /50/);
});

test('rejects unknown fields, mismatched operator types, and inverted between ranges', () => {
  const unknownField = validateScreenerAst({
    id: 'root',
    combinator: 'AND',
    rules: [{ id: 'r1', field: 'drop_table_users', operator: 'eq', value: 1 }],
  });
  assert.equal(unknownField.valid, false);

  const stringOnNumericOp = validateScreenerAst({
    id: 'root',
    combinator: 'AND',
    rules: [{ id: 'r1', field: 'amc', operator: 'gt', value: 'HDFC' }],
  });
  assert.equal(stringOnNumericOp.valid, false);

  const invertedBetween = validateScreenerAst({
    id: 'root',
    combinator: 'AND',
    rules: [{ id: 'r1', field: 'ter_direct', operator: 'between', value: [2.0, 0.5] }],
  });
  assert.equal(invertedBetween.valid, false);
});

test('validateScreenerPresetInput sanitizes preset metadata and rejects short names', () => {
  const bad = validateScreenerPresetInput({
    name: 'A',
    ast: CURATED_SCREENER_PRESETS[0].ast,
  });
  assert.equal(bad.valid, false);

  const good = validateScreenerPresetInput({
    name: '  Core Direct SIP Picks  ',
    description: 'Low-cost direct funds',
    ast: CURATED_SCREENER_PRESETS[0].ast,
    includeStale: false,
    sortBy: 'cagr_3y',
    sortDir: 'desc',
  });
  assert.equal(good.valid, true);
  assert.equal(good.sanitized?.presetKey, 'core_direct_sip_picks');
  assert.equal(good.sanitized?.name, 'Core Direct SIP Picks');
});
