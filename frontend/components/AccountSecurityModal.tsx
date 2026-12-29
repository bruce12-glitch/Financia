import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  KeyRound,
  Lock,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AuthUser } from '../utils/authEngine';
import { apiFetch, isJsonResponse } from '../services/financiaApiClient';

interface AuditEntry {
  id: string;
  timestamp: string;
  event: string;
  maskedIp: string;
  detail: string;
  severity: 'info' | 'warning';
  userId?: string | null;
}

interface SecurityAuditPayload {
  user: { id: string; email: string; name: string; role?: 'investor' | 'admin' };
  protections: Record<string, string>;
  events: AuditEntry[];
  adminEvents?: AuditEntry[];
}

interface AccountSecurityModalProps {
  open: boolean;
  token: string | null;
  onClose: () => void;
  onTokenRotated?: (token: string, user: AuthUser) => void;
  onLogoutAll?: () => void;
}

export const AccountSecurityModal: React.FC<AccountSecurityModalProps> = ({
  open,
  token,
  onClose,
  onTokenRotated,
  onLogoutAll,
}) => {
  const [data, setData] = useState<SecurityAuditPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);
  const [exportingData, setExportingData] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmChecked, setDeleteConfirmChecked] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const loadAudit = useCallback(
    async (activeToken: string, isCancelled?: () => boolean) => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiFetch('/api/security/audit', {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
        if (!res.ok || !isJsonResponse(res)) throw new Error('Unable to load account security activity.');
        const payload = (await res.json()) as SecurityAuditPayload;
        if (!isCancelled?.()) {
          setData(payload);
        }
      } catch (err) {
        if (!isCancelled?.()) {
          setError(err instanceof Error ? err.message : 'Request failed');
        }
      } finally {
        if (!isCancelled?.()) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!open || !token) return;
    let cancelled = false;
    setActionFeedback(null);
    void loadAudit(token, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [open, token, loadAudit]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (newPassword.length < 8) {
      setActionFeedback({ kind: 'err', text: 'New password must be at least 8 characters.' });
      return;
    }
    setChangingPassword(true);
    setActionFeedback(null);
    try {
      const res = await apiFetch('/api/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        token?: string;
        user?: AuthUser;
        error?: string;
      };
      if (!res.ok || !body.token || !body.user) {
        setActionFeedback({
          kind: 'err',
          text: body.error || 'Could not update password. Verify your current password.',
        });
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      onTokenRotated?.(body.token, body.user);
      setActionFeedback({
        kind: 'ok',
        text: 'Password updated with v2 scrypt hashing and prior sessions invalidated.',
      });
      void loadAudit(body.token);
    } catch {
      setActionFeedback({ kind: 'err', text: 'Network error while updating password.' });
    } finally {
      setChangingPassword(false);
    }
  };

  const handleLogoutAllSessions = async () => {
    if (!token) return;
    setRevokingSessions(true);
    setActionFeedback(null);
    try {
      const res = await apiFetch('/api/auth/logout-all', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setActionFeedback({
          kind: 'err',
          text: errBody.error || 'Unable to revoke active sessions.',
        });
        return;
      }
      onLogoutAll?.();
      onClose();
    } catch {
      setActionFeedback({ kind: 'err', text: 'Network error revoking sessions.' });
    } finally {
      setRevokingSessions(false);
    }
  };

  const handleExportWorkspaceData = async () => {
    if (!token) return;
    setExportingData(true);
    setActionFeedback(null);
    try {
      const res = await apiFetch('/api/security/export', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok || !isJsonResponse(res)) {
        setActionFeedback({ kind: 'err', text: 'Could not export portable workspace bundle.' });
        return;
      }
      const bundle = await res.json();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `financia-workspace-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setActionFeedback({
        kind: 'ok',
        text: 'Exported DPDP / GDPR JSON workspace bundle.',
      });
      void loadAudit(token);
    } catch {
      setActionFeedback({ kind: 'err', text: 'Network error exporting workspace data.' });
    } finally {
      setExportingData(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setDeletingAccount(true);
    setActionFeedback(null);
    try {
      const res = await apiFetch('/api/auth/account', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: deletePassword,
          confirm: deleteConfirmChecked,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setActionFeedback({
          kind: 'err',
          text: body.error || 'Unable to delete account. Verify your password and confirmation.',
        });
        return;
      }
      setDeletePassword('');
      setDeleteConfirmChecked(false);
      setShowDeleteConfirm(false);
      onLogoutAll?.();
      onClose();
    } catch {
      setActionFeedback({ kind: 'err', text: 'Network error while deleting account.' });
    } finally {
      setDeletingAccount(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Account Security & Audit Activity"
      data-testid="account-security-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[680px] rounded-[14px] bg-white dark:bg-[#0b1220] border border-[#e5e9f0] dark:border-slate-800 shadow-2xl overflow-hidden text-[#0f172a] dark:text-slate-100">
        <div className="px-5 py-4 border-b border-[#e5e9f0] dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-[8px] bg-[#eff6ff] dark:bg-blue-950/60 text-[#1d4ed8] dark:text-blue-400 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-[16px] font-display font-bold text-[#0f172a] dark:text-white">
                  Account Security &amp; Session Audit
                </h3>
                {data?.user?.role && (
                  <span
                    className={`px-2 py-0.5 rounded-[5px] text-[10px] font-mono font-bold uppercase ${
                      data.user.role === 'admin'
                        ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300'
                        : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {data.user.role}
                  </span>
                )}
              </div>
              <p className="text-[12px] text-[#64748b] dark:text-slate-400">
                Active FinTech transport protections, session controls &amp; workspace portability
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account security dialog"
            className="p-1.5 rounded-[8px] text-[#64748b] dark:text-slate-400 hover:text-[#0f172a] dark:hover:text-white hover:bg-[#f1f5f9] dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 max-h-[78vh] overflow-y-auto space-y-5">
          {loading && !data && (
            <div className="text-[13px] text-[#64748b] dark:text-slate-400 py-6 text-center">
              Loading verified security posture...
            </div>
          )}
          {error && (
            <div className="rounded-[8px] border border-[#fecdd3] dark:border-rose-900 bg-[#fff1f2] dark:bg-rose-950/40 p-3 text-[12.5px] text-[#be123c] dark:text-rose-300">
              {error}
            </div>
          )}
          {actionFeedback && (
            <div
              role="status"
              className={`rounded-[8px] border p-3 text-[12px] font-medium ${
                actionFeedback.kind === 'ok'
                  ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300'
              }`}
            >
              {actionFeedback.text}
            </div>
          )}

          {data && (
            <>
              <div className="rounded-[10px] border border-[#e5e9f0] dark:border-slate-800 bg-[#fbfcfe] dark:bg-slate-900/60 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[12px] font-semibold text-[#0f172a] dark:text-white flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-[#059669] dark:text-emerald-400" />
                    Active Server Safeguards
                  </div>
                  <span className="text-[11px] font-mono text-[#64748b] dark:text-slate-400">
                    {data.user.email}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]">
                  {Object.entries(data.protections).map(([key, desc]) => {
                    const labels: Record<string, string> = {
                      passwordHashing: 'Password Hashing',
                      sessionSigning: 'Session Signing',
                      rateLimiting: 'Rate Limiting',
                      csrfDefense: 'CSRF Defense',
                      transportHeaders: 'Transport Headers',
                      payloadAudit: 'Payload & Audit Trail',
                    };
                    const title = labels[key] || key.replace(/([A-Z])/g, ' $1').trim();
                    return (
                      <div
                        key={key}
                        className="rounded-[7px] bg-white dark:bg-slate-900 border border-[#eef2f6] dark:border-slate-800 p-2.5"
                      >
                        <div className="font-semibold text-[#0f172a] dark:text-slate-100">
                          {title}
                        </div>
                        <div className="text-[11px] text-[#64748b] dark:text-slate-400 mt-0.5 leading-snug">
                          {desc}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Password Rotation & Session Governance Controls */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
                <form
                  onSubmit={handleChangePassword}
                  className="md:col-span-7 rounded-[10px] border border-[#e5e9f0] dark:border-slate-800 bg-[#fbfcfe] dark:bg-slate-900/60 p-3.5 space-y-2.5"
                >
                  <div className="text-[12px] font-semibold text-[#0f172a] dark:text-white flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#2563eb] dark:text-blue-400" />
                    Rotate Account Password
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Current password"
                      aria-label="Current password"
                      className="h-9 px-2.5 rounded-[7px] border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-[#0f172a] dark:text-slate-100 placeholder:text-[#94a3b8]"
                    />
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="New password (8+ mixed chars)"
                      aria-label="New password"
                      className="h-9 px-2.5 rounded-[7px] border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-[#0f172a] dark:text-slate-100 placeholder:text-[#94a3b8]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={changingPassword || !newPassword}
                    className="h-8 px-3 rounded-[7px] bg-[#0f172a] dark:bg-[#2563eb] hover:bg-[#1e293b] dark:hover:bg-[#1d4ed8] text-white text-[11.5px] font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {changingPassword ? 'Rotating Password...' : 'Update Password'}
                  </button>
                </form>

                <div className="md:col-span-5 rounded-[10px] border border-[#e5e9f0] dark:border-slate-800 bg-[#fbfcfe] dark:bg-slate-900/60 p-3.5 flex flex-col justify-between gap-2.5">
                  <div className="text-[12px] font-semibold text-[#0f172a] dark:text-white">
                    Session &amp; DPDP Controls
                  </div>
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={handleExportWorkspaceData}
                      disabled={exportingData}
                      className="h-8 px-3 rounded-[7px] border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-[#f8fafc] dark:hover:bg-slate-800 text-[11.5px] font-semibold text-[#0f172a] dark:text-slate-100 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5 text-[#2563eb] dark:text-blue-400" />
                      <span>{exportingData ? 'Exporting...' : 'Export Workspace JSON'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleLogoutAllSessions}
                      disabled={revokingSessions}
                      className="h-8 px-3 rounded-[7px] border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>{revokingSessions ? 'Revoking...' : 'Log Out All Devices'}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="toggle-delete-account-btn"
                      onClick={() => setShowDeleteConfirm((prev) => !prev)}
                      className="h-8 px-3 rounded-[7px] border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-950 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>Delete Account</span>
                    </button>
                  </div>
                </div>
              </div>

              {showDeleteConfirm && (
                <form
                  onSubmit={handleDeleteAccount}
                  data-testid="delete-account-confirm-form"
                  className="rounded-[10px] border border-rose-300 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/30 p-3.5 space-y-2.5"
                >
                  <div className="text-[12px] font-semibold text-rose-900 dark:text-rose-200">
                    Permanently Delete Account &amp; Workspace Data
                  </div>
                  <p className="text-[11.5px] text-rose-800/90 dark:text-rose-300/90">
                    This permanently erases your account, alerts, watchlists, notes, layouts,
                    presets, and portfolio transactions. This action cannot be undone.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="password"
                      value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)}
                      placeholder="Current password (email accounts)"
                      aria-label="Current password to confirm deletion"
                      className="flex-1 h-9 px-2.5 rounded-[7px] border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-950 text-xs text-[#0f172a] dark:text-slate-100 placeholder:text-[#94a3b8]"
                    />
                    <label className="inline-flex items-center gap-1.5 text-[11.5px] text-rose-900 dark:text-rose-200 px-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={deleteConfirmChecked}
                        onChange={(e) => setDeleteConfirmChecked(e.target.checked)}
                      />
                      <span>I confirm erasure</span>
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      data-testid="confirm-delete-account-btn"
                      disabled={deletingAccount || (!deletePassword && !deleteConfirmChecked)}
                      className="h-8 px-3 rounded-[7px] bg-rose-700 hover:bg-rose-800 text-white text-[11.5px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {deletingAccount ? 'Deleting...' : 'Permanently Delete Account'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowDeleteConfirm(false);
                        setDeletePassword('');
                        setDeleteConfirmChecked(false);
                      }}
                      className="h-8 px-3 rounded-[7px] border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-950 text-[11.5px] font-semibold text-[#334155] dark:text-slate-200 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div>
                <div className="text-[12.5px] font-semibold text-[#0f172a] dark:text-white mb-2">
                  Recent Authenticated Activity ({data.events.length})
                </div>
                {data.events.length === 0 ? (
                  <div className="text-[12px] text-[#64748b] dark:text-slate-400 py-4 border border-[#e5e9f0] dark:border-slate-800 rounded-[8px] text-center">
                    No security events recorded in this session yet.
                  </div>
                ) : (
                  <div className="divide-y divide-[#f1f5f9] dark:divide-slate-800 border border-[#e5e9f0] dark:border-slate-800 rounded-[10px] overflow-hidden max-h-52 overflow-y-auto">
                    {data.events.map((ev) => (
                      <div
                        key={ev.id}
                        className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-[12px] bg-white dark:bg-slate-900"
                      >
                        <div>
                          <div className="font-semibold text-[#0f172a] dark:text-slate-100">
                            {ev.detail}
                          </div>
                          <div className="text-[11px] font-mono text-[#64748b] dark:text-slate-400 mt-0.5">
                            {ev.event} · IP {ev.maskedIp}
                          </div>
                        </div>
                        <span className="text-[11px] font-mono text-[#64748b] dark:text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                          {new Date(ev.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {Array.isArray(data.adminEvents) && (
                <div>
                  <div className="text-[12.5px] font-semibold text-[#0f172a] dark:text-white mb-2 flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    Admin Platform Security Stream ({data.adminEvents.length})
                  </div>
                  <div className="divide-y divide-[#f1f5f9] dark:divide-slate-800 border border-indigo-200 dark:border-indigo-900/60 rounded-[10px] overflow-hidden max-h-48 overflow-y-auto">
                    {data.adminEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="px-3.5 py-2 flex items-start justify-between gap-3 text-[11.5px] bg-indigo-50/30 dark:bg-slate-900"
                      >
                        <div>
                          <div className="font-semibold text-[#0f172a] dark:text-slate-100">
                            {ev.detail}
                          </div>
                          <div className="text-[10.5px] font-mono text-[#64748b] dark:text-slate-400">
                            {ev.event} · user {ev.userId || 'anon'} · IP {ev.maskedIp}
                          </div>
                        </div>
                        <span className="text-[10.5px] font-mono text-[#64748b] dark:text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                          {new Date(ev.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
