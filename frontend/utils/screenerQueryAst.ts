export type ScreenerCombinator = 'AND' | 'OR';

export type ScreenerFieldType = 'number' | 'string' | 'enum';

export type ScreenerFieldKey =
  | 'ter_direct'
  | 'ter_regular'
  | 'cagr_1y'
  | 'cagr_3y'
  | 'cagr_5y'
  | 'benchmark_3y'
  | 'sharpe'
  | 'aum_cr'
  | 'max_drawdown'
  | 'nav'
  | 'category'
  | 'asset_class'
  | 'instrument_type'
  | 'amc'
  | 'plan_type'
  | 'riskometer'
  | 'hygiene_status';

export type ScreenerOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'field_gt'
  | 'field_lt'
  | 'above_pct';

export interface RuleNode {
  id: string;
  field: ScreenerFieldKey;
  operator: ScreenerOperator;
  value?: string | number | Array<string | number> | [number, number] | null;
  compareField?: ScreenerFieldKey;
  pctMultiplier?: number;
}

export interface RuleGroup {
  id: string;
  combinator: ScreenerCombinator;
  rules: Array<RuleNode | RuleGroup>;
}

export interface ScreenerSortSpec {
  sortBy: ScreenerFieldKey;
  sortDir: 'asc' | 'desc';
}

export interface ScreenerPresetRecord {
  id: string;
  presetKey: string;
  name: string;
  description: string;
  ast: RuleGroup;
  includeStale: boolean;
  sortBy: ScreenerFieldKey;
  sortDir: 'asc' | 'desc';
  createdAt: string;
  updatedAt: string;
}

export interface CuratedScreenerPreset {
  id: string;
  name: string;
  description: string;
  tag: string;
  ast: RuleGroup;
  includeStale: boolean;
  sortBy: ScreenerFieldKey;
  sortDir: 'asc' | 'desc';
}

export interface ScreenerFieldMetadata {
  key: ScreenerFieldKey;
  label: string;
  type: ScreenerFieldType;
  unit?: string;
  enumValues?: readonly string[];
  numericHint?: string;
}

export const SCREENER_AST_LIMITS = Object.freeze({
  MAX_DEPTH: 3,
  MAX_PREDICATES: 25,
  MAX_IN_LIST: 50,
  MIN_LIMIT: 1,
  MAX_LIMIT: 200,
  MAX_PRESETS_PER_USER: 100,
  MAX_STRING_VALUE_LEN: 120,
});

export const SCREENER_FIELD_CATALOG: readonly ScreenerFieldMetadata[] = Object.freeze([
  { key: 'ter_direct', label: 'Direct TER (%)', type: 'number', unit: '%', numericHint: '0.45' },
  { key: 'ter_regular', label: 'Regular TER (%)', type: 'number', unit: '%', numericHint: '1.25' },
  { key: 'cagr_1y', label: '1Y Return (%)', type: 'number', unit: '%', numericHint: '18.5' },
  { key: 'cagr_3y', label: '3Y CAGR (%)', type: 'number', unit: '%', numericHint: '15.0' },
  { key: 'cagr_5y', label: '5Y CAGR (%)', type: 'number', unit: '%', numericHint: '14.0' },
  { key: 'benchmark_3y', label: '3Y Benchmark (%)', type: 'number', unit: '%', numericHint: '13.5' },
  { key: 'sharpe', label: 'Sharpe Ratio', type: 'number', numericHint: '1.2' },
  { key: 'aum_cr', label: 'AUM (₹ Cr)', type: 'number', unit: 'Cr', numericHint: '5000' },
  { key: 'max_drawdown', label: '3Y Max Drawdown (%)', type: 'number', unit: '%', numericHint: '-12' },
  { key: 'nav', label: 'Latest NAV / Price', type: 'number', unit: '₹', numericHint: '100' },
  {
    key: 'category',
    label: 'Category / Sub-Category',
    type: 'string',
    enumValues: [
      'Flexi Cap',
      'Large Cap',
      'Mid Cap',
      'Small Cap',
      'ELSS Tax Saver',
      'Gold & Bullion',
      'Gold',
      'Gilt & Sovereign',
      'Liquid Debt',
      'Corporate Bond',
      'Hybrid',
      'Index ETF',
      'Sectoral',
    ],
  },
  {
    key: 'asset_class',
    label: 'Asset Class',
    type: 'enum',
    enumValues: ['Equity', 'Debt', 'Commodities', 'Hybrid'],
  },
  {
    key: 'instrument_type',
    label: 'Instrument Type',
    type: 'enum',
    enumValues: ['Mutual Fund', 'ETF'],
  },
  {
    key: 'amc',
    label: 'AMC / Issuer',
    type: 'string',
    enumValues: [
      'PPFAS Mutual Fund',
      'HDFC Mutual Fund',
      'SBI Mutual Fund',
      'ICICI Prudential Mutual Fund',
      'Nippon India Mutual Fund',
      'Quant Mutual Fund',
      'Motilal Oswal Mutual Fund',
      'Mirae Asset Mutual Fund',
      'Axis Mutual Fund',
      'Kotak Mahindra Mutual Fund',
    ],
  },
  {
    key: 'plan_type',
    label: 'Plan Type',
    type: 'enum',
    enumValues: ['Direct', 'Regular'],
  },
  {
    key: 'riskometer',
    label: 'SEBI Riskometer',
    type: 'enum',
    enumValues: ['Low', 'Low to Moderate', 'Moderate', 'Moderately High', 'High', 'Very High'],
  },
  {
    key: 'hygiene_status',
    label: 'Data Hygiene Status',
    type: 'enum',
    enumValues: ['verified_live', 'stale_nav', 'quarantined'],
  },
]);

export const SCREENER_FIELD_MAP: Readonly<Record<ScreenerFieldKey, ScreenerFieldMetadata>> = Object.freeze(
  SCREENER_FIELD_CATALOG.reduce(
    (acc, item) => {
      acc[item.key] = item;
      return acc;
    },
    {} as Record<ScreenerFieldKey, ScreenerFieldMetadata>
  )
);

const NUMERIC_OPERATORS: ReadonlySet<ScreenerOperator> = new Set([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'in',
  'not_in',
  'field_gt',
  'field_lt',
  'above_pct',
]);

const STRING_OPERATORS: ReadonlySet<ScreenerOperator> = new Set([
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
]);

const ENUM_OPERATORS: ReadonlySet<ScreenerOperator> = new Set([
  'eq',
  'neq',
  'in',
  'not_in',
]);

export function getAllowedOperatorsForField(field: ScreenerFieldKey): ScreenerOperator[] {
  const meta = SCREENER_FIELD_MAP[field];
  if (!meta) return ['eq'];
  if (meta.type === 'number') return Array.from(NUMERIC_OPERATORS);
  if (meta.type === 'enum') return Array.from(ENUM_OPERATORS);
  return Array.from(STRING_OPERATORS);
}

export function isRuleGroup(node: unknown): node is RuleGroup {
  return (
    typeof node === 'object' &&
    node !== null &&
    'combinator' in node &&
    'rules' in node &&
    Array.isArray((node as RuleGroup).rules)
  );
}

export interface ScreenerAstValidationResult {
  valid: boolean;
  error?: string;
  predicateCount: number;
  maxDepthSeen: number;
}

function isFiniteNumericValue(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isSafeStringValue(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.trim().length > 0 &&
    v.trim().length <= SCREENER_AST_LIMITS.MAX_STRING_VALUE_LEN
  );
}

/**
 * Shared client + server AST validator enforcing structural DoS limits and type safety:
 * - max nesting depth 3
 * - max total predicates 25
 * - max IN / NOT IN list length 50
 * - allowlisted fields & operators only
 */
export function validateScreenerAst(ast: unknown): ScreenerAstValidationResult {
  if (!isRuleGroup(ast)) {
    return {
      valid: false,
      error: 'Root screener query must be a valid rule group.',
      predicateCount: 0,
      maxDepthSeen: 0,
    };
  }

  let predicateCount = 0;
  let maxDepthSeen = 0;

  const walk = (group: RuleGroup, depth: number): string | null => {
    if (depth > SCREENER_AST_LIMITS.MAX_DEPTH) {
      return `Maximum rule group nesting depth of ${SCREENER_AST_LIMITS.MAX_DEPTH} exceeded.`;
    }
    if (depth > maxDepthSeen) {
      maxDepthSeen = depth;
    }
    if (group.combinator !== 'AND' && group.combinator !== 'OR') {
      return 'Rule group combinator must be AND or OR.';
    }
    if (!Array.isArray(group.rules)) {
      return 'Rule group must contain a rules array.';
    }

    for (const child of group.rules) {
      if (!child || typeof child !== 'object') {
        return 'Invalid rule node in screener query.';
      }

      if (isRuleGroup(child)) {
        const subErr = walk(child, depth + 1);
        if (subErr) return subErr;
        continue;
      }

      predicateCount += 1;
      if (predicateCount > SCREENER_AST_LIMITS.MAX_PREDICATES) {
        return `Maximum of ${SCREENER_AST_LIMITS.MAX_PREDICATES} total predicates exceeded.`;
      }

      const rule = child as Partial<RuleNode>;
      if (typeof rule.field !== 'string' || !Object.prototype.hasOwnProperty.call(SCREENER_FIELD_MAP, rule.field)) {
        return `Unsupported screener field: ${String(rule.field ?? '')}.`;
      }
      const fieldMeta = SCREENER_FIELD_MAP[rule.field as ScreenerFieldKey];

      const allowedOps =
        fieldMeta.type === 'number'
          ? NUMERIC_OPERATORS
          : fieldMeta.type === 'enum'
            ? ENUM_OPERATORS
            : STRING_OPERATORS;

      if (typeof rule.operator !== 'string' || !allowedOps.has(rule.operator as ScreenerOperator)) {
        return `Operator "${String(rule.operator ?? '')}" is not allowed for field "${fieldMeta.key}".`;
      }

      const op = rule.operator as ScreenerOperator;

      // Cross-field numeric comparison validation
      if (op === 'field_gt' || op === 'field_lt' || op === 'above_pct') {
        if (
          typeof rule.compareField !== 'string' ||
          !Object.prototype.hasOwnProperty.call(SCREENER_FIELD_MAP, rule.compareField)
        ) {
          return `Cross-field operator "${op}" requires a valid numeric compareField.`;
        }
        const rhsMeta = SCREENER_FIELD_MAP[rule.compareField as ScreenerFieldKey];
        if (rhsMeta.type !== 'number') {
          return `Cross-field compareField "${rhsMeta.key}" must be numeric.`;
        }
        if (op === 'above_pct') {
          const mult = rule.pctMultiplier;
          if (!isFiniteNumericValue(mult) || mult <= 0 || mult > 100) {
            return 'above_pct operator requires a finite pctMultiplier between 0 and 100 (e.g., 1.05).';
          }
        }
        continue;
      }

      if (op === 'between') {
        if (
          !Array.isArray(rule.value) ||
          rule.value.length !== 2 ||
          !isFiniteNumericValue(rule.value[0]) ||
          !isFiniteNumericValue(rule.value[1])
        ) {
          return `between operator on "${fieldMeta.key}" requires a [min, max] numeric tuple.`;
        }
        if (rule.value[0] > rule.value[1]) {
          return `between range lower bound cannot exceed upper bound on "${fieldMeta.key}".`;
        }
        continue;
      }

      if (op === 'in' || op === 'not_in') {
        if (!Array.isArray(rule.value) || rule.value.length === 0) {
          return `${op} operator on "${fieldMeta.key}" requires a non-empty list.`;
        }
        if (rule.value.length > SCREENER_AST_LIMITS.MAX_IN_LIST) {
          return `${op} list length exceeds maximum of ${SCREENER_AST_LIMITS.MAX_IN_LIST} items.`;
        }
        for (const item of rule.value) {
          if (fieldMeta.type === 'number') {
            if (!isFiniteNumericValue(item)) {
              return `${op} values for numeric field "${fieldMeta.key}" must be finite numbers.`;
            }
          } else if (!isSafeStringValue(item)) {
            return `${op} values for "${fieldMeta.key}" must be non-empty strings.`;
          }
        }
        continue;
      }

      if (fieldMeta.type === 'number') {
        if (!isFiniteNumericValue(rule.value)) {
          return `Field "${fieldMeta.key}" with operator "${op}" requires a finite numeric value.`;
        }
      } else {
        if (!isSafeStringValue(rule.value)) {
          return `Field "${fieldMeta.key}" with operator "${op}" requires a non-empty text value.`;
        }
      }
    }

    return null;
  };

  const err = walk(ast, 1);
  if (err) {
    return {
      valid: false,
      error: err,
      predicateCount,
      maxDepthSeen,
    };
  }

  return {
    valid: true,
    predicateCount,
    maxDepthSeen,
  };
}

export function normalizeScreenerPresetKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

export interface ScreenerPresetValidationResult {
  valid: boolean;
  error?: string;
  sanitized?: {
    presetKey: string;
    name: string;
    description: string;
    ast: RuleGroup;
    includeStale: boolean;
    sortBy: ScreenerFieldKey;
    sortDir: 'asc' | 'desc';
  };
}

export function validateScreenerPresetInput(input: {
  name?: unknown;
  description?: unknown;
  ast?: unknown;
  includeStale?: unknown;
  sortBy?: unknown;
  sortDir?: unknown;
}): ScreenerPresetValidationResult {
  const rawName = typeof input.name === 'string' ? input.name.trim() : '';
  if (rawName.length < 2 || rawName.length > 64) {
    return { valid: false, error: 'Preset name must be between 2 and 64 characters.' };
  }
  const presetKey = normalizeScreenerPresetKey(rawName);
  if (presetKey.length < 2) {
    return { valid: false, error: 'Preset name must include alphanumeric characters.' };
  }

  const description =
    typeof input.description === 'string' ? input.description.trim().slice(0, 200) : '';

  const astCheck = validateScreenerAst(input.ast);
  if (!astCheck.valid) {
    return { valid: false, error: astCheck.error || 'Invalid screener AST.' };
  }

  const sortByRaw = typeof input.sortBy === 'string' ? input.sortBy.trim() : 'aum_cr';
  const sortBy: ScreenerFieldKey = Object.prototype.hasOwnProperty.call(SCREENER_FIELD_MAP, sortByRaw)
    ? (sortByRaw as ScreenerFieldKey)
    : 'aum_cr';
  const sortDir: 'asc' | 'desc' = input.sortDir === 'asc' ? 'asc' : 'desc';

  return {
    valid: true,
    sanitized: {
      presetKey,
      name: rawName,
      description,
      ast: input.ast as RuleGroup,
      includeStale: Boolean(input.includeStale),
      sortBy,
      sortDir,
    },
  };
}

/**
 * 4 Curated Institutional Starter Presets for Indian Mutual Funds, ETFs, and Commodities.
 */
export const CURATED_SCREENER_PRESETS: readonly CuratedScreenerPreset[] = Object.freeze([
  {
    id: 'preset-low-cost-compounders',
    name: 'Low-Cost Direct Compounders',
    description: 'Direct-plan funds with TER < 0.75% and 3Y CAGR > 15%, or Gold hedges.',
    tag: 'Core Equity + Gold',
    includeStale: false,
    sortBy: 'cagr_3y',
    sortDir: 'desc',
    ast: {
      id: 'grp_root_compounders',
      combinator: 'OR',
      rules: [
        {
          id: 'grp_equity_core',
          combinator: 'AND',
          rules: [
            { id: 'r_ter', field: 'ter_direct', operator: 'lt', value: 0.75 },
            { id: 'r_cagr', field: 'cagr_3y', operator: 'gt', value: 15 },
            { id: 'r_plan', field: 'plan_type', operator: 'eq', value: 'Direct' },
          ],
        },
        {
          id: 'r_gold_hedge',
          field: 'category',
          operator: 'contains',
          value: 'Gold',
        },
      ],
    },
  },
  {
    id: 'preset-defensive-debt-gold',
    name: 'High-Sharpe Defensive Debt & Gold',
    description: 'Debt or Commodities sleeves with shallow max drawdown (> -10%) and Sharpe >= 0.9.',
    tag: 'Capital Preservation',
    includeStale: false,
    sortBy: 'sharpe',
    sortDir: 'desc',
    ast: {
      id: 'grp_root_defensive',
      combinator: 'AND',
      rules: [
        {
          id: 'r_asset',
          field: 'asset_class',
          operator: 'in',
          value: ['Debt', 'Commodities'],
        },
        {
          id: 'r_dd',
          field: 'max_drawdown',
          operator: 'gte',
          value: -10,
        },
        {
          id: 'r_sharpe',
          field: 'sharpe',
          operator: 'gte',
          value: 0.9,
        },
      ],
    },
  },
  {
    id: 'preset-low-dd-flexi-large',
    name: 'Low-Drawdown Flexi & Large Cap',
    description: 'Equity funds beating their 3Y benchmark with AUM > ₹2,500 Cr and low expense drag.',
    tag: 'Alpha / Benchmark',
    includeStale: false,
    sortBy: 'aum_cr',
    sortDir: 'desc',
    ast: {
      id: 'grp_root_flexi',
      combinator: 'AND',
      rules: [
        { id: 'r_eq', field: 'asset_class', operator: 'eq', value: 'Equity' },
        { id: 'r_beat_bm', field: 'cagr_3y', operator: 'field_gt', compareField: 'benchmark_3y' },
        { id: 'r_ter_cmp', field: 'ter_direct', operator: 'field_lt', compareField: 'ter_regular' },
        { id: 'r_aum', field: 'aum_cr', operator: 'gte', value: 2500 },
      ],
    },
  },
  {
    id: 'preset-active-direct-etfs',
    name: 'Active Liquid ETFs & Bullion',
    description: 'Exchange-traded index & commodity ETFs with ultra-low TER <= 0.55%.',
    tag: 'ETF Desk',
    includeStale: false,
    sortBy: 'aum_cr',
    sortDir: 'desc',
    ast: {
      id: 'grp_root_etf',
      combinator: 'AND',
      rules: [
        { id: 'r_etf', field: 'instrument_type', operator: 'eq', value: 'ETF' },
        { id: 'r_etf_ter', field: 'ter_direct', operator: 'lte', value: 0.55 },
      ],
    },
  },
]);

export function createEmptyRule(id?: string): RuleNode {
  return {
    id: id || `rule_${Math.random().toString(36).slice(2, 9)}`,
    field: 'ter_direct',
    operator: 'lt',
    value: 0.75,
  };
}

export function createEmptyRuleGroup(combinator: ScreenerCombinator = 'AND', id?: string): RuleGroup {
  return {
    id: id || `grp_${Math.random().toString(36).slice(2, 9)}`,
    combinator,
    rules: [createEmptyRule()],
  };
}
