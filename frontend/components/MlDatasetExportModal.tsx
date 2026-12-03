import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileJson, FileSpreadsheet, Info, X } from 'lucide-react';
import type { NormalizedChartDataset } from '../utils/chartDataAdapter';
import {
  buildMlExportFilename,
  buildMlFeatureDataset,
  formatMlDatasetCsv,
  formatMlDatasetJson,
  type MlDatasetFundMetadata,
} from '../utils/mlDatasetExporter';

export interface MlDatasetExportModalProps {
  open: boolean;
  onClose: () => void;
  dataset: NormalizedChartDataset;
  metadata: MlDatasetFundMetadata;
}

export const MlDatasetExportModal: React.FC<MlDatasetExportModalProps> = ({
  open,
  onClose,
  dataset,
  metadata,
}) => {
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [includeTrend, setIncludeTrend] = useState<boolean>(true);
  const [includeMomentum, setIncludeMomentum] = useState<boolean>(true);
  const [includeVolatility, setIncludeVolatility] = useState<boolean>(true);
  const [includeReturns, setIncludeReturns] = useState<boolean>(true);
  const [dropWarmupNaNs, setDropWarmupNaNs] = useState<boolean>(true);
  const [downloadedNotice, setDownloadedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const exportResult = useMemo(
    () =>
      buildMlFeatureDataset(dataset, metadata, {
        includeTrend,
        includeMomentum,
        includeVolatility,
        includeReturns,
        dropWarmupNaNs,
      }),
    [
      dataset,
      metadata,
      includeTrend,
      includeMomentum,
      includeVolatility,
      includeReturns,
      dropWarmupNaNs,
    ]
  );

  const previewRows = useMemo(
    () => exportResult.rows.slice(-5).reverse(),
    [exportResult.rows]
  );

  const previewCols = useMemo(
    () => exportResult.columns.filter((c) => !['scheme_name', 'amc', 'category'].includes(c)).slice(0, 10),
    [exportResult.columns]
  );

  if (!open) return null;

  const isNavOnly = exportResult.metadata.dataMode === 'nav_only';

  const handleDownload = () => {
    const content =
      format === 'csv'
        ? formatMlDatasetCsv(exportResult)
        : formatMlDatasetJson(exportResult);
    const mime =
      format === 'csv' ? 'text/csv;charset=utf-8;' : 'application/json;charset=utf-8;';
    const filename = buildMlExportFilename(metadata.schemeCode, format);
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setDownloadedNotice(`Downloaded ${filename} (${exportResult.rowCount} rows × ${exportResult.columns.length} cols)`);
    window.setTimeout(() => setDownloadedNotice(null), 3000);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ml-export-modal-title"
      data-testid="ml-dataset-export-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-[14px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4 bg-slate-50 dark:bg-slate-950">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id="ml-export-modal-title"
                className="text-base font-display font-semibold text-slate-900 dark:text-slate-100"
              >
                Export ML Feature Dataset
              </h2>
              <span
                data-testid="ml-export-data-mode-badge"
                className={`px-2 py-0.5 rounded-[5px] border font-mono text-[11px] font-semibold ${
                  isNavOnly
                    ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                }`}
              >
                {isNavOnly ? 'NAV-Only Daily Series' : 'OHLCV Exchange Series'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
              {metadata.schemeCode} · {metadata.schemeName} ({metadata.instrumentType})
            </p>
          </div>
          <button
            type="button"
            aria-label="Close ML dataset export modal"
            onClick={onClose}
            className="p-1.5 rounded-[7px] text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {/* Asset-Class Gating Notice */}
          <div className="rounded-[9px] border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
            <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <div>
              {isNavOnly ? (
                <span>
                  <strong>Mutual Fund NAV-Only Gating Active:</strong> Exports canonical{' '}
                  <code className="font-mono">date, nav</code> plus technical &amp; quant features. OHLCV-only fields (
                  <code className="font-mono">volume</code>, <code className="font-mono">atr_14</code>) remain strictly{' '}
                  <code className="font-mono">null</code>/empty — no synthetic OHLCV bars are fabricated.
                </span>
              ) : (
                <span>
                  <strong>OHLCV Exchange Mode Active:</strong> Exports full{' '}
                  <code className="font-mono">open, high, low, close, volume</code> series with Wilder{' '}
                  <code className="font-mono">atr_14</code>, trend EMAs, RSI/MACD, Bollinger Bands, and realized return/volatility features.
                </span>
              )}
            </div>
          </div>

          {/* Feature Group Checkboxes + Format Selector */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <fieldset className="rounded-[10px] border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
              <legend className="px-1 text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
                Feature Groups
              </legend>
              <label className="flex items-start gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeTrend}
                  onChange={(e) => setIncludeTrend(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="text-slate-900 dark:text-slate-100">Trend EMAs</strong>{' '}
                  <span className="font-mono text-[11px] text-slate-500">
                    (ema_9, ema_21, ema_50, ema_200)
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeMomentum}
                  onChange={(e) => setIncludeMomentum(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="text-slate-900 dark:text-slate-100">Momentum</strong>{' '}
                  <span className="font-mono text-[11px] text-slate-500">
                    (rsi_14, macd, macd_signal, macd_hist)
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeVolatility}
                  onChange={(e) => setIncludeVolatility(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="text-slate-900 dark:text-slate-100">Volatility &amp; Drawdown</strong>{' '}
                  <span className="font-mono text-[11px] text-slate-500">
                    (bb_upper/mid/lower, vol_20d_ann, drawdown{isNavOnly ? '' : ', atr_14'})
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeReturns}
                  onChange={(e) => setIncludeReturns(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="text-slate-900 dark:text-slate-100">Quantitative Returns</strong>{' '}
                  <span className="font-mono text-[11px] text-slate-500">
                    (ret_1d, ret_5d, ret_20d, log_ret_1d)
                  </span>
                </span>
              </label>
            </fieldset>

            <fieldset className="rounded-[10px] border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
              <legend className="px-1 text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
                Format &amp; Hygiene
              </legend>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="ml-format-csv"
                  onClick={() => setFormat('csv')}
                  className={`p-2.5 rounded-[8px] border text-left transition-colors cursor-pointer ${
                    format === 'csv'
                      ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40'
                      : 'border-slate-200 dark:border-slate-700 hover:border-slate-400'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                    <span>CSV (RFC-4180)</span>
                  </div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    pandas / Excel formula-safe
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="ml-format-json"
                  onClick={() => setFormat('json')}
                  className={`p-2.5 rounded-[8px] border text-left transition-colors cursor-pointer ${
                    format === 'json'
                      ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40'
                      : 'border-slate-200 dark:border-slate-700 hover:border-slate-400'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <FileJson className="w-3.5 h-3.5 text-blue-600" />
                    <span>JSON Schema</span>
                  </div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Typed metadata + rows
                  </div>
                </button>
              </div>

              <label className="flex items-start gap-2 text-xs cursor-pointer pt-1">
                <input
                  type="checkbox"
                  data-testid="ml-drop-warmup-toggle"
                  checked={dropWarmupNaNs}
                  onChange={(e) => setDropWarmupNaNs(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  <strong className="text-slate-900 dark:text-slate-100">Drop Warmup NaNs</strong>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Removes leading bars until all enabled rolling indicators are populated.
                  </span>
                </span>
              </label>

              <div className="pt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800">
                <span>Source Bars: {exportResult.metadata.totalSourceBars}</span>
                <span>
                  Export Rows: <strong>{exportResult.rowCount}</strong> · Cols:{' '}
                  <strong>{exportResult.columns.length}</strong>
                </span>
              </div>
            </fieldset>
          </div>

          {/* 5-Row Tabular Preview */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
                Dataset Preview (Latest 5 Rows · First {previewCols.length} of {exportResult.columns.length} Columns)
              </span>
            </div>
            <div className="rounded-[9px] border border-slate-200 dark:border-slate-800 overflow-x-auto">
              <table
                data-testid="ml-export-preview-table"
                className="w-full text-left border-collapse font-mono text-[11px] tabular-nums"
              >
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                    {previewCols.map((col) => (
                      <th key={col} className="px-2.5 py-2 font-semibold whitespace-nowrap">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {previewRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={previewCols.length}
                        className="px-3 py-4 text-center text-slate-500"
                      >
                        No complete rows after warmup filter — uncheck &ldquo;Drop Warmup NaNs&rdquo; to inspect raw bars.
                      </td>
                    </tr>
                  ) : (
                    previewRows.map((row, idx) => (
                      <tr
                        key={`${row.date}-${idx}`}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                      >
                        {previewCols.map((col) => {
                          const raw = (row as unknown as Record<string, unknown>)[col];
                          const formatted =
                            raw === null || raw === undefined
                              ? '—'
                              : typeof raw === 'number'
                                ? Number.isInteger(raw)
                                  ? raw.toLocaleString('en-IN')
                                  : raw.toFixed(4)
                                : String(raw);
                          return (
                            <td
                              key={col}
                              className="px-2.5 py-1.5 whitespace-nowrap text-slate-800 dark:text-slate-200"
                            >
                              {formatted}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
            {downloadedNotice || `Filename: ${buildMlExportFilename(metadata.schemeCode, format)}`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3.5 rounded-[8px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="ml-export-download-btn"
              disabled={exportResult.rowCount === 0}
              onClick={handleDownload}
              className="h-9 px-4 rounded-[8px] bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download {format.toUpperCase()} ({exportResult.rowCount} rows)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
