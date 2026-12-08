import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  deleteHygieneWhitelist,
  fetchGatewayTelemetry,
  fetchHygieneWhitelist,
  putHygieneWhitelist,
  type GatewayMetricsResponse,
  type HygieneWhitelistEntry,
} from '../services/financiaApiClient';
import { loadStoredAuthSession } from '../utils/authEngine';

interface AdminHygieneGatewayPanelProps {
  onWhitelistChanged?: () => void;
}

export const AdminHygieneGatewayPanel: React.FC<AdminHygieneGatewayPanelProps> = ({
  onWhitelistChanged,
}) => {
  const [session, setSession] = useState(() => loadStoredAuthSession());
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [telemetry, setTelemetry] = useState<GatewayMetricsResponse | null>(null);
  const [whitelist, setWhitelist] = useState<HygieneWhitelistEntry[]>([]);
  const [schemeCode, setSchemeCode] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  useEffect(() => {
    const syncAuth = () => setSession(loadStoredAuthSession());
    window.addEventListener('financia-auth-change', syncAuth);
    return () => window.removeEventListener('financia-auth-change', syncAuth);
  }, []);

  const isAdmin = session?.user?.role === 'admin' && Boolean(session?.token);

  const loadAdminTelemetry = useCallback(async () => {
    if (!session?.token || session?.user?.role !== 'admin') return;
    setLoading(true);
    setErrorMsg('');
    try {
      const [metricsRes, wlRes] = await Promise.all([
        fetchGatewayTelemetry(session.token),
        fetchHygieneWhitelist(session.token),
      ]);
      if (metricsRes) setTelemetry(metricsRes);
      if (wlRes.ok) {
        setWhitelist(wlRes.whitelisted);
      } else if (wlRes.error) {
        setErrorMsg(wlRes.error);
      }
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (isAdmin && expanded) {
      void loadAdminTelemetry();
    }
  }, [isAdmin, expanded, loadAdminTelemetry]);

  if (!isAdmin) return null;

  const handleAddWhitelist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session?.token) return;
    const cleanCode = schemeCode.trim();
    if (!/^[A-Za-z0-9._-]{2,32}$/.test(cleanCode)) {
      setErrorMsg('Enter a valid scheme code (2-32 alphanumeric characters).');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await putHygieneWhitelist(
        session.token,
        cleanCode,
        reason.trim() || 'Manually whitelisted by analyst'
      );
      if (!res.ok) {
        setErrorMsg(res.error || 'Failed to update whitelist.');
        return;
      }
      setSchemeCode('');
      setReason('');
      setStatusMsg(`Whitelisted scheme ${cleanCode.toUpperCase()}.`);
      await loadAdminTelemetry();
      onWhitelistChanged?.();
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveWhitelist = async (code: string) => {
    if (!session?.token) return;
    setErrorMsg('');
    setStatusMsg('');
    const res = await deleteHygieneWhitelist(session.token, code);
    if (!res.ok) {
      setErrorMsg(res.error || 'Failed to remove whitelist entry.');
      return;
    }
    setStatusMsg(`Removed whitelist override for ${code}.`);
    await loadAdminTelemetry();
    onWhitelistChanged?.();
  };

  return (
    <div
      data-testid="admin-hygiene-gateway-panel"
      className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 px-4 sm:px-5 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            Admin Hygiene &amp; Gateway Controls
          </span>
          <span className="px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-mono text-[10px]">
            ADMIN
          </span>
        </div>

        <div className="flex items-center gap-2">
          {expanded && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAdminTelemetry()}
              className="h-7 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="h-7 px-2.5 rounded-md bg-slate-900 dark:bg-blue-600 text-white text-[11px] font-semibold cursor-pointer"
          >
            {expanded ? 'Hide Controls' : 'Manage Whitelist & Telemetry'}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-4 text-xs">
          {/* Gateway & Circuit Metrics */}
          {telemetry && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 tabular-nums">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-2.5">
                <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  L1 Cache Hit Ratio
                </div>
                <div className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {telemetry.gateway.hitRatioPct.toFixed(1)}%
                </div>
                <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                  {telemetry.gateway.l1Entries} / {telemetry.gateway.maxL1Entries} entries
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-2.5">
                <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Gateway Throughput
                </div>
                <div className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {(telemetry.gateway.hits + telemetry.gateway.misses).toLocaleString('en-IN')} req
                </div>
                <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                  Coalesced {telemetry.gateway.coalescedRequests} · SWR {telemetry.gateway.backgroundRefreshes}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-2.5">
                <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Upstream Circuits
                </div>
                <div className="flex flex-wrap gap-1 mt-1">
                  {telemetry.gateway.circuits.length === 0 ? (
                    <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                      <Activity className="w-3 h-3" /> All Healthy
                    </span>
                  ) : (
                    telemetry.gateway.circuits.map((c) => (
                      <span
                        key={c.provider}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                          c.state === 'OPEN'
                            ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                            : c.state === 'HALF_OPEN'
                              ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                              : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        }`}
                      >
                        {c.provider}: {c.state}
                      </span>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-2.5">
                <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
                  Last AMFI Catalog Sync
                </div>
                <div className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {telemetry.lastSync?.updatedCount ?? telemetry.catalog.activeSchemes} synced
                </div>
                <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {telemetry.gateway.lastAmfiSyncUtc || telemetry.catalog.latestNavDate || 'Pending'}
                </div>
              </div>
            </div>
          )}

          {/* Add Scheme to Hygiene Whitelist */}
          <form onSubmit={handleAddWhitelist} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={schemeCode}
              onChange={(e) => setSchemeCode(e.target.value)}
              placeholder="AMFI Scheme Code (e.g. 122639)"
              className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-slate-100 w-48"
            />
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Analyst override reason..."
              className="flex-1 min-w-[200px] h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={submitting}
              className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Whitelist Scheme</span>
            </button>
          </form>

          {errorMsg && (
            <div className="flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {statusMsg && (
            <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{statusMsg}</span>
            </div>
          )}

          {/* Active Whitelist Overrides */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 font-mono text-[10.5px] uppercase text-slate-500 dark:text-slate-400">
              Active Hygiene Whitelist Overrides ({whitelist.length})
            </div>
            {whitelist.length === 0 ? (
              <div className="px-3 py-3 text-slate-500 dark:text-slate-400">
                No manual hygiene whitelist overrides recorded.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-44 overflow-y-auto">
                {whitelist.map((entry) => (
                  <div
                    key={entry.scheme_code}
                    className="px-3 py-2 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                        {entry.scheme_code}
                      </span>
                      <span className="mx-2 text-slate-400">·</span>
                      <span className="text-slate-600 dark:text-slate-300">{entry.reason}</span>
                      <span className="ml-2 text-[10.5px] font-mono text-slate-400">
                        by {entry.added_by}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRemoveWhitelist(entry.scheme_code)}
                      aria-label={`Remove whitelist entry ${entry.scheme_code}`}
                      className="p-1 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
