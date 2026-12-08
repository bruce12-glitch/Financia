import {
  isRuleGroup,
  SCREENER_AST_LIMITS,
  validateScreenerAst,
  type RuleGroup,
  type RuleNode,
  type ScreenerFieldKey,
  type ScreenerFieldType,
} from '../frontend/utils/screenerQueryAst.ts';

export interface AllowedColumnDef {
  readonly sqlColumn: string;
  readonly type: ScreenerFieldType;
  readonly caseInsensitive?: boolean;
}

/**
 * Frozen SQLite identifier allowlist mapping logical AST fields strictly to verified
 * columns on `fund_terminal_catalog` (never interpolated from user strings).
 */
export const ALLOWED_SCREENER_COLUMNS: Readonly<Record<ScreenerFieldKey, AllowedColumnDef>> = Object.freeze({
  ter_direct: Object.freeze({ sqlColumn: 'c.ter_direct', type: 'number' }),
  ter_regular: Object.freeze({ sqlColumn: 'c.ter_regular', type: 'number' }),
  cagr_1y: Object.freeze({ sqlColumn: 'c.cagr_1y', type: 'number' }),
  cagr_3y: Object.freeze({ sqlColumn: 'c.cagr_3y', type: 'number' }),
  cagr_5y: Object.freeze({ sqlColumn: 'c.cagr_5y', type: 'number' }),
  benchmark_3y: Object.freeze({ sqlColumn: 'c.benchmark_3y', type: 'number' }),
  sharpe: Object.freeze({ sqlColumn: 'c.sharpe', type: 'number' }),
  aum_cr: Object.freeze({ sqlColumn: 'c.fund_aum_cr', type: 'number' }),
  max_drawdown: Object.freeze({ sqlColumn: 'c.max_drawdown', type: 'number' }),
  nav: Object.freeze({ sqlColumn: 'c.nav', type: 'number' }),
  category: Object.freeze({ sqlColumn: 'c.sub_category', type: 'string', caseInsensitive: true }),
  asset_class: Object.freeze({ sqlColumn: 'c.asset_class', type: 'enum', caseInsensitive: true }),
  instrument_type: Object.freeze({ sqlColumn: 'c.instrument_type', type: 'enum', caseInsensitive: true }),
  amc: Object.freeze({ sqlColumn: 'c.amc', type: 'string', caseInsensitive: true }),
  plan_type: Object.freeze({ sqlColumn: 'c.plan_type', type: 'enum', caseInsensitive: true }),
  riskometer: Object.freeze({ sqlColumn: 'c.riskometer', type: 'enum', caseInsensitive: true }),
  hygiene_status: Object.freeze({ sqlColumn: 'c.hygiene_status', type: 'enum', caseInsensitive: true }),
});

export interface CompileScreenerQueryInput {
  ast: unknown;
  includeStale?: boolean;
  sortBy?: unknown;
  sortDir?: unknown;
  limit?: unknown;
  offset?: unknown;
  searchText?: unknown;
}

export interface CompiledScreenerQuery {
  whereSql: string;
  orderBySql: string;
  params: Array<string | number>;
  limit: number;
  offset: number;
  appliedHygieneFilter: 'verified_live_only' | 'verified_and_stale';
}

export class ScreenerCompileError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ScreenerCompileError';
    this.statusCode = statusCode;
  }
}

function escapeSqlLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function getVerifiedColumn(field: unknown): AllowedColumnDef {
  if (typeof field !== 'string' || !Object.prototype.hasOwnProperty.call(ALLOWED_SCREENER_COLUMNS, field)) {
    throw new ScreenerCompileError('Invalid or unsupported screener column.');
  }
  return ALLOWED_SCREENER_COLUMNS[field as ScreenerFieldKey];
}

function compileRuleNode(rule: RuleNode, params: Array<string | number>): string {
  const col = getVerifiedColumn(rule.field);
  const lhs = col.sqlColumn;

  // Special handling for `category`: match either sub_category or asset_class seamlessly
  const isCategoryField = rule.field === 'category';

  switch (rule.operator) {
    case 'eq': {
      if (col.type === 'number') {
        params.push(Number(rule.value));
        return `${lhs} = ?`;
      }
      const val = String(rule.value ?? '').trim().toLowerCase();
      if (isCategoryField) {
        params.push(val, val, `%${escapeSqlLike(val)}%`);
        return `(LOWER(COALESCE(c.sub_category, '')) = ? OR LOWER(COALESCE(c.asset_class, '')) = ? OR LOWER(COALESCE(c.sub_category, '')) LIKE ? ESCAPE '\\')`;
      }
      params.push(val);
      return `LOWER(COALESCE(${lhs}, '')) = ?`;
    }

    case 'neq': {
      if (col.type === 'number') {
        params.push(Number(rule.value));
        return `${lhs} != ?`;
      }
      const val = String(rule.value ?? '').trim().toLowerCase();
      if (isCategoryField) {
        params.push(val, val, `%${escapeSqlLike(val)}%`);
        return `(LOWER(COALESCE(c.sub_category, '')) != ? AND LOWER(COALESCE(c.asset_class, '')) != ? AND LOWER(COALESCE(c.sub_category, '')) NOT LIKE ? ESCAPE '\\')`;
      }
      params.push(val);
      return `LOWER(COALESCE(${lhs}, '')) != ?`;
    }

    case 'gt':
      params.push(Number(rule.value));
      return `${lhs} > ?`;

    case 'gte':
      params.push(Number(rule.value));
      return `${lhs} >= ?`;

    case 'lt':
      params.push(Number(rule.value));
      return `${lhs} < ?`;

    case 'lte':
      params.push(Number(rule.value));
      return `${lhs} <= ?`;

    case 'between': {
      const [lo, hi] = rule.value as [number, number];
      params.push(Number(lo), Number(hi));
      return `(${lhs} BETWEEN ? AND ?)`;
    }

    case 'in':
    case 'not_in': {
      const list = rule.value as Array<string | number>;
      const placeholders = list.map(() => '?').join(', ');
      const opSql = rule.operator === 'in' ? 'IN' : 'NOT IN';
      if (col.type === 'number') {
        for (const v of list) params.push(Number(v));
        return `${lhs} ${opSql} (${placeholders})`;
      }
      for (const v of list) params.push(String(v).trim().toLowerCase());
      return `LOWER(COALESCE(${lhs}, '')) ${opSql} (${placeholders})`;
    }

    case 'contains': {
      const needle = `%${escapeSqlLike(String(rule.value ?? '').trim().toLowerCase())}%`;
      if (isCategoryField) {
        params.push(needle, needle, needle);
        return `(LOWER(COALESCE(c.sub_category, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.asset_class, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.scheme_name, '')) LIKE ? ESCAPE '\\')`;
      }
      params.push(needle);
      return `LOWER(COALESCE(${lhs}, '')) LIKE ? ESCAPE '\\'`;
    }

    case 'field_gt': {
      const rhsCol = getVerifiedColumn(rule.compareField);
      return `(${lhs} IS NOT NULL AND ${rhsCol.sqlColumn} IS NOT NULL AND ${lhs} > ${rhsCol.sqlColumn})`;
    }

    case 'field_lt': {
      const rhsCol = getVerifiedColumn(rule.compareField);
      return `(${lhs} IS NOT NULL AND ${rhsCol.sqlColumn} IS NOT NULL AND ${lhs} < ${rhsCol.sqlColumn})`;
    }

    case 'above_pct': {
      const rhsCol = getVerifiedColumn(rule.compareField);
      const mult = Number(rule.pctMultiplier);
      params.push(mult);
      return `(${lhs} IS NOT NULL AND ${rhsCol.sqlColumn} IS NOT NULL AND ${lhs} > (${rhsCol.sqlColumn} * ?))`;
    }

    default:
      throw new ScreenerCompileError('Unsupported screener operator.');
  }
}

function compileRuleGroup(group: RuleGroup, params: Array<string | number>): string | null {
  const parts: string[] = [];
  for (const child of group.rules) {
    if (isRuleGroup(child)) {
      const sub = compileRuleGroup(child, params);
      if (sub) parts.push(`(${sub})`);
    } else {
      parts.push(compileRuleNode(child, params));
    }
  }
  if (parts.length === 0) return null;
  const joiner = group.combinator === 'OR' ? ' OR ' : ' AND ';
  return parts.join(joiner);
}

/**
 * Compiles a validated screener AST + hygiene filter + sort + pagination into
 * strictly parameterized SQLite clauses with zero user string interpolation.
 */
export function compileScreenerQuery(input: CompileScreenerQueryInput): CompiledScreenerQuery {
  const validation = validateScreenerAst(input.ast);
  if (!validation.valid) {
    throw new ScreenerCompileError(validation.error || 'Invalid screener query AST.');
  }

  const params: Array<string | number> = [];
  const clauses: string[] = [];

  // Mandatory Safe Hygiene Default Filtering:
  // Exclude quarantined always; exclude stale_nav unless includeStale === true.
  const includeStale = input.includeStale === true;
  if (includeStale) {
    clauses.push(`c.hygiene_status IN (?, ?)`);
    params.push('verified_live', 'stale_nav');
  } else {
    clauses.push(`c.hygiene_status = ?`);
    params.push('verified_live');
  }

  // Optional free-text search filter (strictly bound via ? parameters)
  if (typeof input.searchText === 'string' && input.searchText.trim().length > 0) {
    const cleanQ = escapeSqlLike(input.searchText.trim().slice(0, 80).toLowerCase());
    const likePat = `%${cleanQ}%`;
    clauses.push(
      `(LOWER(c.scheme_name) LIKE ? ESCAPE '\\' OR LOWER(c.amc) LIKE ? ESCAPE '\\' OR LOWER(c.scheme_code) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.isin, '')) LIKE ? ESCAPE '\\')`
    );
    params.push(likePat, likePat, likePat, likePat);
  }

  const astClause = compileRuleGroup(input.ast as RuleGroup, params);
  if (astClause) {
    clauses.push(`(${astClause})`);
  }

  // Strict allowlisted ORDER BY validation
  let sortColSql = 'c.fund_aum_cr';
  if (input.sortBy !== undefined && input.sortBy !== null && input.sortBy !== '') {
    const sortDef = getVerifiedColumn(input.sortBy);
    sortColSql = sortDef.sqlColumn;
  }
  if (
    input.sortDir !== undefined &&
    input.sortDir !== null &&
    input.sortDir !== '' &&
    input.sortDir !== 'asc' &&
    input.sortDir !== 'desc'
  ) {
    throw new ScreenerCompileError('Sort direction must be "asc" or "desc".');
  }
  const sortDirSql = input.sortDir === 'asc' ? 'ASC' : 'DESC';

  const rawLimit = input.limit === undefined ? 50 : Number(input.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(SCREENER_AST_LIMITS.MIN_LIMIT, Math.min(SCREENER_AST_LIMITS.MAX_LIMIT, Math.floor(rawLimit)))
    : 50;

  const rawOffset = input.offset === undefined ? 0 : Number(input.offset);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;

  return {
    whereSql: `WHERE ${clauses.join(' AND ')}`,
    orderBySql: `ORDER BY CASE WHEN ${sortColSql} IS NULL THEN 1 ELSE 0 END, ${sortColSql} ${sortDirSql}, c.scheme_code ASC`,
    params,
    limit,
    offset,
    appliedHygieneFilter: includeStale ? 'verified_and_stale' : 'verified_live_only',
  };
}
