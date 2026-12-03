import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bookmark,
  Check,
  Database,
  Filter,
  FolderPlus,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  CURATED_SCREENER_PRESETS,
  createEmptyRule,
  createEmptyRuleGroup,
  getAllowedOperatorsForField,
  isRuleGroup,
  SCREENER_AST_LIMITS,
  SCREENER_FIELD_CATALOG,
  SCREENER_FIELD_MAP,
  validateScreenerAst,
  type CuratedScreenerPreset,
  type RuleGroup,
  type RuleNode,
  type ScreenerCombinator,
  type ScreenerFieldKey,
  type ScreenerOperator,
  type ScreenerPresetRecord,
} from '../utils/screenerQueryAst';
import {
  deleteUserScreenerPreset,
  executeScreenerAstQuery,
  fetchCatalogHygieneSummary,
  fetchSavedScreenerPresets,
  saveUserScreenerPreset,
  type CatalogHygieneSummary,
  type ScreenerAstQueryResponse,
  type V1SearchFundItem,
} from '../services/financiaApiClient';
import { loadStoredAuthSession } from '../utils/authEngine';

const OPERATOR_LABELS: Record<ScreenerOperator, string> = {
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  between: 'Between',
  in: 'In List',
  not_in: 'Not In',
  contains: 'Contains',
  field_gt: '> Field',
  field_lt: '< Field',
  above_pct: '> Field ×',
};

const NUMERIC_FIELDS = SCREENER_FIELD_CATALOG.filter((f) => f.type === 'number');

const SORTABLE_FIELDS: Array<{ key: ScreenerFieldKey; label: string }> = [
  { key: 'cagr_3y', label: '3Y CAGR (%)' },
  { key: 'cagr_1y', label: '1Y Return (%)' },
  { key: 'aum_cr', label: 'AUM (₹ Cr)' },
  { key: 'ter_direct', label: 'Direct TER (%)' },
  { key: 'sharpe', label: 'Sharpe Ratio' },
  { key: 'max_drawdown', label: '3Y Max DD (%)' },
  { key: 'nav', label: 'Latest NAV' },
];

export interface ScreenerRuleBuilderProps {
  onQueryResult?: (result: ScreenerAstQueryResponse, ast: RuleGroup) => void;
  onResetSqlMode?: () => void;
  activeSqlResult?: ScreenerAstQueryResponse | null;
  searchText?: string;
  compact?: boolean;
}

function updateGroupTree(
  group: RuleGroup,
  targetId: string,
  updater: (target: RuleGroup) => RuleGroup
): RuleGroup {
  if (group.id === targetId) {
    return updater(group);
  }
  return {
    ...group,
    rules: group.rules.map((child) =>
      isRuleGroup(child) ? updateGroupTree(child, targetId, updater) : child
    ),
  };
}

function removeNodeFromTree(group: RuleGroup, targetId: string): RuleGroup {
  return {
    ...group,
    rules: group.rules
      .filter((child) => child.id !== targetId)
      .map((child) => (isRuleGroup(child) ? removeNodeFromTree(child, targetId) : child)),
  };
}

function updateRuleInTree(
  group: RuleGroup,
  ruleId: string,
  updater: (rule: RuleNode) => RuleNode
): RuleGroup {
  return {
    ...group,
    rules: group.rules.map((child) => {
      if (isRuleGroup(child)) {
        return updateRuleInTree(child, ruleId, updater);
      }
      return child.id === ruleId ? updater(child) : child;
    }),
  };
}

function buildDefaultValueForOperator(
  field: ScreenerFieldKey,
  operator: ScreenerOperator
): Partial<RuleNode> {
  const meta = SCREENER_FIELD_MAP[field];
  if (operator === 'field_gt' || operator === 'field_lt') {
    const fallbackCompare: ScreenerFieldKey =
      field === 'cagr_3y' ? 'benchmark_3y' : field === 'ter_direct' ? 'ter_regular' : 'benchmark_3y';
    return { value: null, compareField: fallbackCompare, pctMultiplier: undefined };
  }
  if (operator === 'above_pct') {
    return { value: null, compareField: 'benchmark_3y', pctMultiplier: 1.05 };
  }
  if (operator === 'between') {
    return {
      value: field === 'ter_direct' ? [0.1, 0.85] : field === 'cagr_3y' ? [10, 25] : [0, 100],
      compareField: undefined,
      pctMultiplier: undefined,
    };
  }
  if (operator === 'in' || operator === 'not_in') {
    if (meta.type === 'number') {
      return { value: [0.5, 1.0], compareField: undefined, pctMultiplier: undefined };
    }
    const first = meta.enumValues?.[0] || 'Equity';
    return { value: [first], compareField: undefined, pctMultiplier: undefined };
  }
  if (meta.type === 'number') {
    const defaultNum = meta.numericHint ? Number(meta.numericHint) : 10;
    return {
      value: Number.isFinite(defaultNum) ? defaultNum : 10,
      compareField: undefined,
      pctMultiplier: undefined,
    };
  }
  return {
    value: meta.enumValues?.[0] || 'Direct',
    compareField: undefined,
    pctMultiplier: undefined,
  };
}

export const ScreenerRuleBuilder: React.FC<ScreenerRuleBuilderProps> = ({
  onQueryResult,
  onResetSqlMode,
  activeSqlResult,
  searchText,
  compact = false,
}) => {
  const [ast, setAst] = useState<RuleGroup>(() => CURATED_SCREENER_PRESETS[0].ast);
  const [includeStale, setIncludeStale] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<ScreenerFieldKey>('cagr_3y');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [running, setRunning] = useState<boolean>(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ScreenerAstQueryResponse | null>(
    activeSqlResult ?? null
  );
  const [hygieneSummary, setHygieneSummary] = useState<CatalogHygieneSummary | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>(CURATED_SCREENER_PRESETS[0].id);

  // Authenticated User Saved Presets
  const [authToken, setAuthToken] = useState<string | null>(() => loadStoredAuthSession()?.token ?? null);
  const [savedPresets, setSavedPresets] = useState<ScreenerPresetRecord[]>([]);
  const [saveModalOpen, setSaveModalOpen] = useState<boolean>(false);
  const [presetNameInput, setPresetNameInput] = useState<string>('');
  const [presetDescInput, setPresetDescInput] = useState<string>('');
  const [savingPreset, setSavingPreset] = useState<boolean>(false);
  const [presetFeedback, setPresetFeedback] = useState<string | null>(null);

  const astValidation = useMemo(() => validateScreenerAst(ast), [ast]);

  // Refresh hygiene summary and saved user presets on mount
  useEffect(() => {
    let cancelled = false;
    fetchCatalogHygieneSummary().then((summary) => {
      if (!cancelled && summary) setHygieneSummary(summary);
    });

    const session = loadStoredAuthSession();
    const token = session?.token ?? null;
    setAuthToken(token);
    if (token) {
      fetchSavedScreenerPresets<ScreenerPresetRecord>(token).then((presets) => {
        if (!cancelled) setSavedPresets(presets);
      });
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const runQuery = useCallback(
    async (override?: {
      ast?: RuleGroup;
      includeStale?: boolean;
      sortBy?: ScreenerFieldKey;
      sortDir?: 'asc' | 'desc';
    }) => {
      const targetAst = override?.ast ?? ast;
      const targetIncludeStale = override?.includeStale ?? includeStale;
      const targetSortBy = override?.sortBy ?? sortBy;
      const targetSortDir = override?.sortDir ?? sortDir;

      const check = validateScreenerAst(targetAst);
      if (!check.valid) {
        setQueryError(check.error || 'Please complete all filter rule values before executing.');
        return;
      }

      setRunning(true);
      setQueryError(null);
      const { data, error } = await executeScreenerAstQuery({
        ast: targetAst,
        includeStale: targetIncludeStale,
        sortBy: targetSortBy,
        sortDir: targetSortDir,
        limit: 100,
        offset: 0,
        searchText: searchText?.trim() || undefined,
      });
      setRunning(false);

      if (error || !data) {
        setQueryError(error || 'Failed to execute screener query.');
        return;
      }

      setLastResult(data);
      onQueryResult?.(data, targetAst);
    },
    [ast, includeStale, sortBy, sortDir, searchText, onQueryResult]
  );

  const handleLoadCuratedPreset = (preset: CuratedScreenerPreset) => {
    setAst(preset.ast);
    setIncludeStale(preset.includeStale);
    setSortBy(preset.sortBy);
    setSortDir(preset.sortDir);
    setActivePresetId(preset.id);
    void runQuery({
      ast: preset.ast,
      includeStale: preset.includeStale,
      sortBy: preset.sortBy,
      sortDir: preset.sortDir,
    });
  };

  const handleLoadUserPreset = (preset: ScreenerPresetRecord) => {
    setAst(preset.ast);
    setIncludeStale(preset.includeStale);
    setSortBy(preset.sortBy);
    setSortDir(preset.sortDir);
    setActivePresetId(preset.id);
    void runQuery({
      ast: preset.ast,
      includeStale: preset.includeStale,
      sortBy: preset.sortBy,
      sortDir: preset.sortDir,
    });
  };

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const session = loadStoredAuthSession();
    const token = session?.token ?? authToken;
    if (!token) {
      setPresetFeedback('Sign in to save personal screener presets.');
      return;
    }
    if (!presetNameInput.trim()) return;
    setSavingPreset(true);
    setPresetFeedback(null);
    const res = await saveUserScreenerPreset<ScreenerPresetRecord>(token, {
      name: presetNameInput.trim(),
      description: presetDescInput.trim(),
      ast,
      includeStale,
      sortBy,
      sortDir,
    });
    setSavingPreset(false);
    if (res.error) {
      setPresetFeedback(res.error);
      return;
    }
    setSavedPresets(res.presets);
    if (res.preset) setActivePresetId(res.preset.id);
    setPresetNameInput('');
    setPresetDescInput('');
    setSaveModalOpen(false);
    setPresetFeedback('Preset saved to workspace.');
    window.setTimeout(() => setPresetFeedback(null), 2500);
  };

  const handleDeleteUserPreset = async (presetId: string) => {
    const session = loadStoredAuthSession();
    const token = session?.token ?? authToken;
    if (!token) return;
    const res = await deleteUserScreenerPreset<ScreenerPresetRecord>(token, presetId);
    if (res.ok) {
      setSavedPresets(res.presets);
      if (activePresetId === presetId) setActivePresetId(null);
    }
  };

  const handleReset = () => {
    const fresh: RuleGroup = {
      id: 'grp_root_reset',
      combinator: 'AND',
      rules: [createEmptyRule('r_default_ter')],
    };
    setAst(fresh);
    setIncludeStale(false);
    setSortBy('aum_cr');
    setSortDir('desc');
    setActivePresetId(null);
    setQueryError(null);
    setLastResult(null);
    onResetSqlMode?.();
  };

  const renderRuleRow = (rule: RuleNode, parentGroupId: string) => {
    const fieldMeta = SCREENER_FIELD_MAP[rule.field];
    const allowedOps = getAllowedOperatorsForField(rule.field);
    const isCrossField =
      rule.operator === 'field_gt' ||
      rule.operator === 'field_lt' ||
      rule.operator === 'above_pct';
    const isListOp = rule.operator === 'in' || rule.operator === 'not_in';

    return (
      <div
        key={rule.id}
        data-testid={`screener-rule-row-${rule.id}`}
        className="flex flex-wrap items-center gap-2 rounded-[8px] border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 px-2.5 py-2"
      >
        {/* Field Picker */}
        <select
          aria-label="Filter field"
          value={rule.field}
          onChange={(e) => {
            const nextField = e.target.value as ScreenerFieldKey;
            const nextAllowed = getAllowedOperatorsForField(nextField);
            const nextOp = nextAllowed.includes(rule.operator) ? rule.operator : nextAllowed[0];
            const nextDefaults = buildDefaultValueForOperator(nextField, nextOp);
            setAst((prev) =>
              updateRuleInTree(prev, rule.id, (r) => ({
                ...r,
                field: nextField,
                operator: nextOp,
                ...nextDefaults,
              }))
            );
            setActivePresetId(null);
          }}
          className="h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
        >
          {SCREENER_FIELD_CATALOG.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>

        {/* Operator Picker */}
        <select
          aria-label="Filter operator"
          value={rule.operator}
          onChange={(e) => {
            const nextOp = e.target.value as ScreenerOperator;
            const nextDefaults = buildDefaultValueForOperator(rule.field, nextOp);
            setAst((prev) =>
              updateRuleInTree(prev, rule.id, (r) => ({
                ...r,
                operator: nextOp,
                ...nextDefaults,
              }))
            );
            setActivePresetId(null);
          }}
          className="h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-mono font-semibold text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-600 cursor-pointer"
        >
          {allowedOps.map((op) => (
            <option key={op} value={op}>
              {OPERATOR_LABELS[op]}
            </option>
          ))}
        </select>

        {/* Type-Aware Value Editor */}
        {isCrossField ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="Compare against field"
              value={rule.compareField || 'benchmark_3y'}
              onChange={(e) => {
                const nextCompare = e.target.value as ScreenerFieldKey;
                setAst((prev) =>
                  updateRuleInTree(prev, rule.id, (r) => ({ ...r, compareField: nextCompare }))
                );
                setActivePresetId(null);
              }}
              className="h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
            >
              {NUMERIC_FIELDS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
            {rule.operator === 'above_pct' && (
              <input
                type="number"
                step="0.05"
                min="0.05"
                max="10"
                aria-label="Percentage multiplier"
                value={typeof rule.pctMultiplier === 'number' ? rule.pctMultiplier : 1.05}
                onChange={(e) => {
                  const num = Number(e.target.value);
                  setAst((prev) =>
                    updateRuleInTree(prev, rule.id, (r) => ({
                      ...r,
                      pctMultiplier: Number.isFinite(num) ? num : 1.05,
                    }))
                  );
                }}
                className="w-20 h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-right font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
              />
            )}
          </div>
        ) : rule.operator === 'between' ? (
          <div className="flex items-center gap-1.5 font-mono tabular-nums">
            <input
              type="number"
              step="any"
              aria-label="Minimum value"
              value={Array.isArray(rule.value) ? Number(rule.value[0] ?? 0) : 0}
              onChange={(e) => {
                const lo = Number(e.target.value);
                const hi = Array.isArray(rule.value) ? Number(rule.value[1] ?? 100) : 100;
                setAst((prev) =>
                  updateRuleInTree(prev, rule.id, (r) => ({ ...r, value: [lo, hi] }))
                );
              }}
              className="w-20 h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-right text-xs text-slate-900 dark:text-slate-100"
            />
            <span className="text-[11px] text-slate-500">to</span>
            <input
              type="number"
              step="any"
              aria-label="Maximum value"
              value={Array.isArray(rule.value) ? Number(rule.value[1] ?? 100) : 100}
              onChange={(e) => {
                const lo = Array.isArray(rule.value) ? Number(rule.value[0] ?? 0) : 0;
                const hi = Number(e.target.value);
                setAst((prev) =>
                  updateRuleInTree(prev, rule.id, (r) => ({ ...r, value: [lo, hi] }))
                );
              }}
              className="w-20 h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-right text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
        ) : isListOp && fieldMeta.enumValues ? (
          <div className="flex flex-wrap items-center gap-1">
            {fieldMeta.enumValues.slice(0, 8).map((opt) => {
              const selectedList = Array.isArray(rule.value) ? rule.value.map(String) : [];
              const active = selectedList.includes(opt);
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => {
                    const nextList = active
                      ? selectedList.filter((v) => v !== opt)
                      : [...selectedList, opt];
                    setAst((prev) =>
                      updateRuleInTree(prev, rule.id, (r) => ({
                        ...r,
                        value: nextList.length > 0 ? nextList : [opt],
                      }))
                    );
                    setActivePresetId(null);
                  }}
                  className={`px-2 py-1 rounded-[5px] border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                      : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-blue-500'
                  }`}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        ) : fieldMeta.type === 'number' ? (
          <div className="flex items-center gap-1">
            <input
              type="number"
              step="any"
              aria-label={`Value for ${fieldMeta.label}`}
              value={typeof rule.value === 'number' ? rule.value : ''}
              onChange={(e) => {
                const raw = e.target.value;
                const num = raw === '' ? null : Number(raw);
                setAst((prev) =>
                  updateRuleInTree(prev, rule.id, (r) => ({
                    ...r,
                    value: num !== null && Number.isFinite(num) ? num : null,
                  }))
                );
                setActivePresetId(null);
              }}
              placeholder={fieldMeta.numericHint || '0'}
              className="w-24 h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-right font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
            />
            {fieldMeta.unit && (
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {fieldMeta.unit}
              </span>
            )}
          </div>
        ) : fieldMeta.type === 'enum' && fieldMeta.enumValues ? (
          <select
            aria-label={`Value for ${fieldMeta.label}`}
            value={typeof rule.value === 'string' ? rule.value : fieldMeta.enumValues[0]}
            onChange={(e) => {
              const val = e.target.value;
              setAst((prev) =>
                updateRuleInTree(prev, rule.id, (r) => ({ ...r, value: val }))
              );
              setActivePresetId(null);
            }}
            className="h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 cursor-pointer"
          >
            {fieldMeta.enumValues.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            aria-label={`Text value for ${fieldMeta.label}`}
            list={fieldMeta.enumValues ? `list-${rule.field}` : undefined}
            value={typeof rule.value === 'string' ? rule.value : ''}
            onChange={(e) => {
              const val = e.target.value;
              setAst((prev) =>
                updateRuleInTree(prev, rule.id, (r) => ({ ...r, value: val }))
              );
              setActivePresetId(null);
            }}
            placeholder={fieldMeta.enumValues?.[0] || 'Enter value...'}
            className="min-w-[140px] h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
          />
        )}

        <button
          type="button"
          aria-label={`Remove ${fieldMeta.label} rule`}
          onClick={() => {
            setAst((prev) => removeNodeFromTree(prev, rule.id));
            setActivePresetId(null);
          }}
          className="ml-auto p-1.5 rounded-[6px] text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
          title="Remove rule"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>

        {fieldMeta.enumValues && (
          <datalist id={`list-${rule.field}`}>
            {fieldMeta.enumValues.map((opt) => (
              <option key={opt} value={opt} />
            ))}
          </datalist>
        )}
      </div>
    );
  };

  const renderGroup = (group: RuleGroup, depth: number, isRoot: boolean) => {
    const canAddNestedGroup = depth < SCREENER_AST_LIMITS.MAX_DEPTH;
    const canAddPredicate = astValidation.predicateCount < SCREENER_AST_LIMITS.MAX_PREDICATES;

    return (
      <div
        key={group.id}
        data-testid={`screener-rule-group-depth-${depth}`}
        className={`rounded-[10px] border p-3 space-y-2.5 ${
          isRoot
            ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950'
            : 'border-slate-200/90 dark:border-slate-700/80 bg-slate-50/40 dark:bg-slate-900/50 ml-3'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div
              role="group"
              aria-label="Logic group combinator"
              className="inline-flex items-center rounded-[6px] border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 p-0.5"
            >
              {(['AND', 'OR'] as ScreenerCombinator[]).map((comb) => (
                <button
                  key={comb}
                  type="button"
                  onClick={() => {
                    setAst((prev) =>
                      updateGroupTree(prev, group.id, (g) => ({ ...g, combinator: comb }))
                    );
                    setActivePresetId(null);
                  }}
                  className={`px-2 py-0.5 rounded-[4px] font-mono text-[11px] font-bold transition-colors cursor-pointer ${
                    group.combinator === comb
                      ? comb === 'AND'
                        ? 'bg-slate-900 text-white dark:bg-blue-600'
                        : 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {comb}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {isRoot ? 'Root Group' : `Nested Group (L${depth})`}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!canAddPredicate}
              data-testid={`screener-add-rule-${depth}`}
              onClick={() => {
                setAst((prev) =>
                  updateGroupTree(prev, group.id, (g) => ({
                    ...g,
                    rules: [...g.rules, createEmptyRule()],
                  }))
                );
                setActivePresetId(null);
              }}
              className="h-7 px-2 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-blue-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3 h-3 text-blue-600" />
              <span>Add Rule</span>
            </button>

            {canAddNestedGroup && (
              <button
                type="button"
                disabled={!canAddPredicate}
                data-testid={`screener-add-group-${depth}`}
                onClick={() => {
                  setAst((prev) =>
                    updateGroupTree(prev, group.id, (g) => ({
                      ...g,
                      rules: [
                        ...g.rules,
                        createEmptyRuleGroup(g.combinator === 'AND' ? 'OR' : 'AND'),
                      ],
                    }))
                  );
                  setActivePresetId(null);
                }}
                className="h-7 px-2 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                <FolderPlus className="w-3 h-3 text-indigo-600" />
                <span>Add Group</span>
              </button>
            )}

            {!isRoot && (
              <button
                type="button"
                aria-label="Delete nested group"
                onClick={() => {
                  setAst((prev) => removeNodeFromTree(prev, group.id));
                  setActivePresetId(null);
                }}
                className="p-1.5 rounded-[6px] text-slate-400 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {group.rules.length === 0 ? (
          <div className="rounded-[6px] border border-dashed border-slate-300 dark:border-slate-700 px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
            Empty group — click <strong>Add Rule</strong> to add a filter condition.
          </div>
        ) : (
          <div className="space-y-2">
            {group.rules.map((child) =>
              isRuleGroup(child) ? renderGroup(child, depth + 1, false) : renderRuleRow(child, group.id)
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="screener-rule-builder"
      className={`rounded-[12px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ${
        compact ? 'p-3.5 space-y-3' : 'p-4 md:p-5 space-y-4'
      }`}
    >
      {/* Top Bar: Title + Live SQLite Hygiene Telemetry */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <Filter className="w-4 h-4 text-blue-600 shrink-0" />
          <div>
            <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
              Composable SQLite Screener Engine
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Nested AND/OR predicates compiled with strict parameterized SQLite bindings across Mutual Funds, ETFs &amp; Commodities.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
          {hygieneSummary && (
            <div
              data-testid="hygiene-summary-bar"
              className="inline-flex items-center gap-2 rounded-[7px] border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 text-slate-600 dark:text-slate-300"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Verified: {hygieneSummary.verifiedLive.toLocaleString('en-IN')}</span>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <span className="text-amber-700 dark:text-amber-300">
                Stale: {hygieneSummary.staleNav.toLocaleString('en-IN')}
              </span>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <span className="text-rose-700 dark:text-rose-300">
                Quarantined: {hygieneSummary.quarantined.toLocaleString('en-IN')}
              </span>
            </div>
          )}
          <span className="text-slate-500 dark:text-slate-400">
            {astValidation.predicateCount}/{SCREENER_AST_LIMITS.MAX_PREDICATES} rules · L
            {astValidation.maxDepthSeen}/{SCREENER_AST_LIMITS.MAX_DEPTH}
          </span>
        </div>
      </div>

      {/* Curated Starter Presets + User Saved Presets */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-1">
            Starter Screens:
          </span>
          {CURATED_SCREENER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`curated-preset-${preset.id}`}
              onClick={() => handleLoadCuratedPreset(preset)}
              title={preset.description}
              className={`h-7 px-2.5 rounded-[6px] border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                activePresetId === preset.id
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                  : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-500'
              }`}
            >
              {preset.name}
            </button>
          ))}
        </div>

        {/* Authenticated User Presets Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Bookmark className="w-3 h-3 text-blue-600" />
              <span>My Presets:</span>
            </span>
            {savedPresets.length > 0 ? (
              savedPresets.map((preset) => (
                <span
                  key={preset.id}
                  className={`inline-flex items-center rounded-[6px] border overflow-hidden text-xs ${
                    activePresetId === preset.id
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleLoadUserPreset(preset)}
                    className="px-2 py-0.5 font-medium hover:underline cursor-pointer whitespace-nowrap"
                  >
                    {preset.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete saved preset ${preset.name}`}
                    onClick={() => void handleDeleteUserPreset(preset.id)}
                    className="px-1.5 py-0.5 border-l border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))
            ) : (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {authToken
                  ? 'No saved presets yet — build a query and click Save Preset.'
                  : 'Sign in to persist personal presets across sessions.'}
              </span>
            )}
          </div>

          <button
            type="button"
            data-testid="screener-open-save-preset"
            onClick={() => setSaveModalOpen((p) => !p)}
            className="h-7 px-2.5 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-blue-500 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3 h-3 text-blue-600" />
            <span>Save Preset</span>
          </button>
        </div>

        {saveModalOpen && (
          <form
            onSubmit={handleSavePreset}
            data-testid="screener-save-preset-form"
            className="rounded-[8px] border border-blue-200 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/30 p-3 flex flex-wrap items-center gap-2"
          >
            <input
              type="text"
              required
              minLength={2}
              maxLength={64}
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              placeholder="Preset name (e.g., Direct Core + Gold Hedge)"
              className="flex-1 min-w-[200px] h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs text-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              maxLength={200}
              value={presetDescInput}
              onChange={(e) => setPresetDescInput(e.target.value)}
              placeholder="Optional note..."
              className="flex-1 min-w-[160px] h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs text-slate-900 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={savingPreset}
              className="h-8 px-3 rounded-[6px] bg-slate-900 dark:bg-blue-600 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {savingPreset ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span>Persist</span>
            </button>
          </form>
        )}

        {presetFeedback && (
          <div className="text-xs font-medium text-blue-700 dark:text-blue-300">
            {presetFeedback}
          </div>
        )}
      </div>

      {/* Recursive AST Group Builder */}
      {renderGroup(ast, 1, true)}

      {/* Execution Bar: Hygiene Toggle + Sort + Execute */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="screener-include-stale-toggle"
              checked={includeStale}
              onChange={(e) => setIncludeStale(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="font-medium">Include Stale NAVs</span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              (Quarantined always excluded)
            </span>
          </label>

          <div className="flex items-center gap-1.5">
            <label htmlFor="ast-sort-by" className="text-xs text-slate-500 dark:text-slate-400">
              SQL Sort:
            </label>
            <select
              id="ast-sort-by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ScreenerFieldKey)}
              className="h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-medium text-slate-900 dark:text-slate-100 cursor-pointer"
            >
              {SORTABLE_FIELDS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
            <select
              aria-label="SQL sort direction"
              value={sortDir}
              onChange={(e) => setSortDir(e.target.value as 'asc' | 'desc')}
              className="h-8 rounded-[6px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-mono font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
            >
              <option value="desc">DESC</option>
              <option value="asc">ASC</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {lastResult && (
            <span
              data-testid="screener-sql-result-summary"
              className="inline-flex items-center gap-1.5 rounded-[6px] border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 text-xs font-mono tabular-nums text-emerald-800 dark:text-emerald-300"
            >
              <Database className="w-3.5 h-3.5 shrink-0" />
              <span>
                {lastResult.totalCount.toLocaleString('en-IN')} matched · {lastResult.queryTimeMs}ms
              </span>
            </span>
          )}

          <button
            type="button"
            onClick={handleReset}
            className="h-8 px-2.5 rounded-[7px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            data-testid="screener-run-sql-btn"
            disabled={running}
            onClick={() => void runQuery()}
            className="h-8 px-3.5 rounded-[7px] bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>Run SQLite Screen</span>
          </button>
        </div>
      </div>

      {queryError && (
        <div
          role="alert"
          className="rounded-[8px] border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
        >
          {queryError}
        </div>
      )}
    </div>
  );
};

export type { V1SearchFundItem };
