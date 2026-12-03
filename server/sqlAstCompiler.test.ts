import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_SCREENER_COLUMNS,
  compileScreenerQuery,
  ScreenerCompileError,
} from './sqlAstCompiler.ts';
import type { RuleGroup } from '../frontend/utils/screenerQueryAst.ts';

test('compiles nested (TER < 0.75 AND CAGR_3Y > 15) OR (Category == Gold) with exact parentheses and ? bindings', () => {
  const ast: RuleGroup = {
    id: 'root',
    combinator: 'OR',
    rules: [
      {
        id: 'nested_and',
        combinator: 'AND',
        rules: [
          { id: 'r1', field: 'ter_direct', operator: 'lt', value: 0.75 },
          { id: 'r2', field: 'cagr_3y', operator: 'gt', value: 15 },
        ],
      },
      { id: 'r3', field: 'category', operator: 'eq', value: 'Gold' },
    ],
  };

  const compiled = compileScreenerQuery({
    ast,
    includeStale: false,
    sortBy: 'cagr_3y',
    sortDir: 'desc',
    limit: 50,
    offset: 0,
  });

  assert.equal(compiled.appliedHygieneFilter, 'verified_live_only');
  assert.match(compiled.whereSql, /c\.hygiene_status = \?/);
  assert.match(compiled.whereSql, /\(\(c\.ter_direct < \? AND c\.cagr_3y > \?\) OR \(/);
  assert.equal(compiled.params[0], 'verified_live');
  assert.equal(compiled.params[1], 0.75);
  assert.equal(compiled.params[2], 15);
  assert.equal(compiled.params[3], 'gold');
  assert.equal(compiled.limit, 50);
  assert.match(compiled.orderBySql, /c\.cagr_3y DESC/);
});

test('excludes stale_nav by default and includes stale_nav (never quarantined) when includeStale is true', () => {
  const emptyAst: RuleGroup = { id: 'root', combinator: 'AND', rules: [] };

  const strictRes = compileScreenerQuery({ ast: emptyAst });
  assert.equal(strictRes.appliedHygieneFilter, 'verified_live_only');
  assert.deepEqual(strictRes.params, ['verified_live']);

  const withStale = compileScreenerQuery({ ast: emptyAst, includeStale: true });
  assert.equal(withStale.appliedHygieneFilter, 'verified_and_stale');
  assert.deepEqual(withStale.params, ['verified_live', 'stale_nav']);
  assert.doesNotMatch(withStale.whereSql, /quarantined/i);
});

test('rejects SQL injection payloads in field, operator, and sortBy', () => {
  assert.throws(
    () =>
      compileScreenerQuery({
        ast: {
          id: 'root',
          combinator: 'AND',
          rules: [{ id: 'r1', field: 'ter_direct; DROP TABLE terminal_schemes; --', operator: 'lt', value: 1 }],
        },
      }),
    ScreenerCompileError
  );

  assert.throws(
    () =>
      compileScreenerQuery({
        ast: {
          id: 'root',
          combinator: 'AND',
          rules: [{ id: 'r1', field: 'ter_direct', operator: '< 1 OR 1=1 --', value: 1 }],
        },
      }),
    ScreenerCompileError
  );

  assert.throws(
    () =>
      compileScreenerQuery({
        ast: { id: 'root', combinator: 'AND', rules: [] },
        sortBy: 'nav DESC; DELETE FROM terminal_schemes;--',
      }),
    ScreenerCompileError
  );

  assert.throws(
    () =>
      compileScreenerQuery({
        ast: { id: 'root', combinator: 'AND', rules: [] },
        sortBy: 'nav',
        sortDir: 'DESC; DROP TABLE terminal_schemes',
      }),
    ScreenerCompileError
  );
});

test('safely parameterizes SQL injection payloads in string values and searchText', () => {
  const malicious = "Gold' OR '1'='1'; DROP TABLE terminal_schemes; --";
  const compiled = compileScreenerQuery({
    ast: {
      id: 'root',
      combinator: 'AND',
      rules: [{ id: 'r1', field: 'amc', operator: 'contains', value: malicious }],
    },
    searchText: "'; UNION SELECT * FROM sqlite_master --",
  });

  // SQL text must never contain the raw payload — only `?` placeholders
  assert.equal(compiled.whereSql.includes('DROP TABLE'), false);
  assert.equal(compiled.whereSql.includes('UNION SELECT'), false);
  assert.ok(compiled.params.some((p) => typeof p === 'string' && p.includes('drop table')));
});

test('clamps limit to 1..200 and freezes ALLOWED_SCREENER_COLUMNS registry', () => {
  assert.equal(Object.isFrozen(ALLOWED_SCREENER_COLUMNS), true);

  const high = compileScreenerQuery({
    ast: { id: 'root', combinator: 'AND', rules: [] },
    limit: 99999,
    offset: -50,
  });
  assert.equal(high.limit, 200);
  assert.equal(high.offset, 0);

  const low = compileScreenerQuery({
    ast: { id: 'root', combinator: 'AND', rules: [] },
    limit: 0,
  });
  assert.equal(low.limit, 1);
});

test('compiles cross-field comparisons (field_gt, field_lt, above_pct) cleanly', () => {
  const compiled = compileScreenerQuery({
    ast: {
      id: 'root',
      combinator: 'AND',
      rules: [
        { id: 'r1', field: 'cagr_3y', operator: 'field_gt', compareField: 'benchmark_3y' },
        { id: 'r2', field: 'ter_direct', operator: 'field_lt', compareField: 'ter_regular' },
        {
          id: 'r3',
          field: 'cagr_3y',
          operator: 'above_pct',
          compareField: 'benchmark_3y',
          pctMultiplier: 1.1,
        },
      ],
    },
  });

  assert.match(compiled.whereSql, /c\.cagr_3y > c\.benchmark_3y/);
  assert.match(compiled.whereSql, /c\.ter_direct < c\.ter_regular/);
  assert.match(compiled.whereSql, /c\.cagr_3y > \(c\.benchmark_3y \* \?\)/);
  assert.deepEqual(compiled.params, ['verified_live', 1.1]);
});
