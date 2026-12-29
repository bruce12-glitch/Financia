import React, { useEffect, useState } from 'react';
import { FileText, ShieldCheck, Scale, X } from 'lucide-react';

export type LegalTabId = 'privacy' | 'terms' | 'sebi';

interface LegalDisclosuresModalProps {
  open: boolean;
  initialTab?: LegalTabId;
  onClose: () => void;
}

const TABS: Array<{
  id: LegalTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'privacy', label: 'Privacy Policy (DPDP)', icon: ShieldCheck },
  { id: 'terms', label: 'Terms of Service', icon: FileText },
  { id: 'sebi', label: 'SEBI Disclosures', icon: Scale },
];

export const LegalDisclosuresModal: React.FC<LegalDisclosuresModalProps> = ({
  open,
  initialTab = 'privacy',
  onClose,
}) => {
  const [tab, setTab] = useState<LegalTabId>(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Legal, Privacy & Regulatory Disclosures"
      data-testid="legal-disclosures-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[680px] rounded-[14px] bg-white dark:bg-[#0b1220] border border-[#e5e9f0] dark:border-slate-800 shadow-2xl overflow-hidden text-[#0f172a] dark:text-slate-100">
        <div className="px-5 py-4 border-b border-[#e5e9f0] dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-[16px] font-display font-bold text-[#0f172a] dark:text-white">
              Legal, Privacy &amp; Disclosures
            </h3>
            <p className="text-[12px] text-[#64748b] dark:text-slate-400">
              Financia data handling, DPDP rights &amp; non-advisory regulatory notice
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close legal disclosures"
            className="p-1.5 rounded-[8px] text-[#64748b] dark:text-slate-400 hover:bg-[#f1f5f9] dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 border-b border-[#e5e9f0] dark:border-slate-800 flex flex-wrap gap-1.5">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`px-3 py-2 text-[12px] font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? 'border-[#2563eb] text-[#1d4ed8] dark:text-blue-400'
                    : 'border-transparent text-[#64748b] dark:text-slate-400 hover:text-[#0f172a] dark:hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="p-5 max-h-[65vh] overflow-y-auto space-y-3 text-[13px] leading-relaxed text-[#334155] dark:text-slate-300">
          {tab === 'privacy' && (
            <>
              <p className="font-semibold text-[#0f172a] dark:text-white">
                DPDP Act 2023 &amp; Data Minimization Summary
              </p>
              <p>
                <strong>RAM-Only CAS PDF Processing:</strong> Uploaded NSDL, CDSL, or
                CAMS/KFintech CAS PDF statements are decrypted and parsed strictly in volatile
                worker memory. Raw PDF files and passwords are never written to disk, never
                logged, and buffers are zeroed immediately after extraction.
              </p>
              <p>
                <strong>PII Masking:</strong> PAN numbers, Demat account IDs, and folio numbers
                are masked before responses are returned to the browser. Only extracted portfolio
                transactions you explicitly commit are saved to your private account workspace.
              </p>
              <p>
                <strong>Your Rights (Export &amp; Erasure):</strong> You can export your complete
                workspace JSON or permanently delete your account and associated portfolio data at
                any time from <em>Account Security &amp; Session Audit</em>.
              </p>
              <p className="text-[11.5px] text-[#64748b] dark:text-slate-400">
                Note: This summary is a baseline product disclosure. Formal legal counsel review
                and grievance officer contact details should be finalized prior to commercial launch.
              </p>
            </>
          )}

          {tab === 'terms' && (
            <>
              <p className="font-semibold text-[#0f172a] dark:text-white">
                Terms of Service (Draft Baseline)
              </p>
              <p>
                Financia provides historical market data views, mutual fund analytics, and
                portfolio ledger utilities for personal research use only. Access is granted on an
                &ldquo;as-is&rdquo; basis without warranty of continuous uptime or third-party feed
                accuracy.
              </p>
              <p>
                Automated scraping, credential sharing, reverse-engineering of proprietary scoring
                engines, and redistribution of licensed market feeds are prohibited. You remain
                responsible for securing your account credentials and verifying tax/accounting
                outputs independently.
              </p>
              <p className="text-[11.5px] text-[#64748b] dark:text-slate-400">
                All software, analytics modules, and UI assets are proprietary and confidential
                (© 2026 Financia).
              </p>
            </>
          )}

          {tab === 'sebi' && (
            <>
              <p className="font-semibold text-[#0f172a] dark:text-white">
                SEBI Non-Advisory Research Disclosure
              </p>
              <p>
                <strong>Not Investment Advice:</strong> Financia is not registered with SEBI as an
                Investment Adviser (IA), Research Analyst (RA), or Stock Broker. Nothing presented
                in the terminal, AI summaries, screeners, stress tests, or comparison tools
                constitutes a buy, sell, or hold recommendation.
              </p>
              <p>
                <strong>Market Risk &amp; Data Attribution:</strong> Mutual fund and securities
                investments are subject to market risks. Historical NAVs and past returns (sourced
                from AMFI, mfapi/mfnav, FMP, and public market feeds) do not guarantee future
                results. Always verify scheme documents (SID/KIM) before investing.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
