import React, { useState } from 'react';
import { CheckCircle2, Clock, ShieldAlert } from 'lucide-react';
import type { CatalogHygieneStatus } from '../services/financiaApiClient';

export interface DataHealthBadgeProps {
  status?: CatalogHygieneStatus | null;
  reason?: string | null;
  latestNavDate?: string | null;
  businessDaysStale?: number | null;
  compact?: boolean;
  className?: string;
}

const STATUS_META: Record<
  CatalogHygieneStatus,
  {
    label: string;
    shortLabel: string;
    containerClass: string;
    iconClass: string;
    defaultReason: string;
  }
> = {
  verified_live: {
    label: 'Verified',
    shortLabel: 'Verified',
    containerClass:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    defaultReason: 'Active NAV verified against latest AMFI feed',
  },
  stale_nav: {
    label: 'Stale NAV',
    shortLabel: 'Stale',
    containerClass:
      'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/80',
    iconClass: 'text-amber-600 dark:text-amber-400',
    defaultReason: 'NAV older than 30 business days relative to latest catalog sync',
  },
  quarantined: {
    label: 'Quarantined',
    shortLabel: 'Quarantined',
    containerClass:
      'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800/80',
    iconClass: 'text-rose-600 dark:text-rose-400',
    defaultReason: 'Excluded from default rankings due to invalid NAV or inactive/merged status',
  },
};

export const DataHealthBadge: React.FC<DataHealthBadgeProps> = ({
  status = 'verified_live',
  reason,
  latestNavDate,
  businessDaysStale,
  compact = false,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const resolvedStatus: CatalogHygieneStatus =
    status === 'stale_nav' || status === 'quarantined' ? status : 'verified_live';
  const meta = STATUS_META[resolvedStatus];
  const displayReason = (reason && reason.trim()) || meta.defaultReason;
  const staleDays =
    typeof businessDaysStale === 'number' && Number.isFinite(businessDaysStale)
      ? Math.max(0, Math.round(businessDaysStale))
      : 0;

  const Icon =
    resolvedStatus === 'verified_live'
      ? CheckCircle2
      : resolvedStatus === 'stale_nav'
        ? Clock
        : ShieldAlert;

  return (
    <span
      className={`relative inline-flex items-center ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <span
        role="status"
        tabIndex={0}
        data-testid={`data-health-badge-${resolvedStatus}`}
        aria-label={`Data hygiene status: ${meta.label}. ${displayReason}`}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        className={`inline-flex items-center gap-1 rounded-[5px] border font-mono font-semibold whitespace-nowrap shrink-0 select-none cursor-help transition-colors ${
          compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
        } ${meta.containerClass}`}
      >
        <Icon className={`${compact ? 'w-2.5 h-2.5' : 'w-3 h-3'} shrink-0 ${meta.iconClass}`} />
        <span>{compact ? meta.shortLabel : meta.label}</span>
      </span>

      {open && (
        <span
          role="tooltip"
          className="absolute left-0 top-full mt-1.5 z-50 w-64 rounded-[10px] border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 text-left shadow-lg pointer-events-none"
        >
          <span className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800">
            <span className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
              AMFI Data Hygiene · {meta.label}
            </span>
            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {staleDays === 0 ? '0d lag' : `${staleDays}d lag`}
            </span>
          </span>
          <span className="block text-[11px] leading-snug text-slate-600 dark:text-slate-300">
            {displayReason}
          </span>
          {latestNavDate && (
            <span className="mt-1.5 block text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Latest NAV Date: {latestNavDate}
            </span>
          )}
        </span>
      )}
    </span>
  );
};
