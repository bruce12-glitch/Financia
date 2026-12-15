import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Briefcase,
  FlaskConical,
  Globe2,
  LayoutGrid,
  LineChart,
  SlidersHorizontal,
} from 'lucide-react';
import {
  MOBILE_WORKSPACE_NAV_ITEMS,
  MobileNavDestinationId,
  SCROLL_SPY_SECTION_IDS,
  SectionRectMetric,
  WorkspaceViewId,
  resolveActiveMobileNavTab,
  resolveScrollSpySection,
} from '../utils/mobileNavEngine';

interface MobileWorkspaceBottomNavProps {
  activeView: WorkspaceViewId;
  activeSectionHint?: string | null;
  onOpenFrontend: () => void;
  onJumpToSection: (sectionId: string) => void;
  onOpenTerminal: () => void;
  onOpenPortfolio?: () => void;
  onOpenBacktest?: () => void;
}

const DESTINATION_ICONS: Record<
  MobileNavDestinationId,
  React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
> = {
  workspace: LayoutGrid,
  screener: SlidersHorizontal,
  markets: BarChart3,
  planner: Briefcase,
  terminal: LineChart,
};

export const MobileWorkspaceBottomNav: React.FC<MobileWorkspaceBottomNavProps> = ({
  activeView,
  activeSectionHint = null,
  onOpenFrontend,
  onJumpToSection,
  onOpenTerminal,
  onOpenPortfolio,
  onOpenBacktest,
}) => {
  const [observedSectionId, setObservedSectionId] = useState<string>(
    activeSectionHint || 'workspace-overview'
  );
  const manualLockUntilRef = useRef<number>(0);

  // Sync immediate section hint when parent triggers a programmatic navigation
  useEffect(() => {
    if (activeView === 'frontend' && activeSectionHint) {
      setObservedSectionId(activeSectionHint);
      manualLockUntilRef.current = Date.now() + 750;
    }
  }, [activeView, activeSectionHint]);

  // Passive rAF-throttled scroll-spy while inside the Frontend Workspace
  useEffect(() => {
    if (activeView !== 'frontend') return;

    let rafId: number | null = null;

    const updateActiveFromScroll = () => {
      rafId = null;
      if (Date.now() < manualLockUntilRef.current) return;

      const metrics: SectionRectMetric[] = [];
      for (const sectionId of SCROLL_SPY_SECTION_IDS) {
        const el = document.getElementById(sectionId);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        metrics.push({ sectionId, top: rect.top, bottom: rect.bottom });
      }
      if (metrics.length === 0) return;

      const nextSection = resolveScrollSpySection(metrics, 148);
      setObservedSectionId((prev) => (prev === nextSection ? prev : nextSection));
    };

    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateActiveFromScroll);
    };

    // Initial pass after lazy sections settle
    const initTimer = window.setTimeout(updateActiveFromScroll, 180);
    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', handleScroll, { passive: true });

    return () => {
      window.clearTimeout(initTimer);
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleScroll);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [activeView]);

  const activeTab = resolveActiveMobileNavTab(activeView, observedSectionId);

  const handleSelect = (destinationId: MobileNavDestinationId, sectionId: string) => {
    manualLockUntilRef.current = Date.now() + 800;

    if (destinationId === 'terminal') {
      onOpenTerminal();
      return;
    }

    setObservedSectionId(sectionId);

    if (destinationId === 'workspace') {
      onOpenFrontend();
      return;
    }

    onJumpToSection(sectionId);
  };

  return (
    <nav
      aria-label="Mobile workspace navigation"
      data-testid="mobile-workspace-bottom-nav"
      className="fixed inset-x-0 bottom-0 z-40 lg:hidden bg-white/95 dark:bg-[#050914]/95 backdrop-blur-xl border-t border-slate-200/90 dark:border-white/[0.1] shadow-[0_-4px_20px_rgba(15,23,42,0.06)] dark:shadow-[0_-4px_24px_rgba(0,0,0,0.45)] pb-[env(safe-area-inset-bottom)]"
    >
      <div className="flex items-center h-14 max-w-xl mx-auto px-1">
        <div className="grid grid-cols-5 flex-1 h-full">
          {MOBILE_WORKSPACE_NAV_ITEMS.map((item) => {
            const Icon = DESTINATION_ICONS[item.id];
            const isActive = activeTab === item.id;

            return (
              <button
                key={item.id}
                type="button"
                data-testid={`mobile-nav-${item.id}`}
                aria-label={item.ariaLabel}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleSelect(item.id, item.sectionId)}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] h-full px-1 rounded-[8px] transition-colors active:scale-[0.96] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]/60 ${
                  isActive
                    ? 'text-[#2563eb] dark:text-[#38bdf8]'
                    : 'text-slate-500 dark:text-[#94a3b8] hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {/* Crisp top active hairline indicator */}
                <span
                  aria-hidden="true"
                  className={`absolute top-0 left-1/2 -translate-x-1/2 h-[2px] w-7 rounded-full transition-opacity ${
                    isActive
                      ? 'bg-[#2563eb] dark:bg-[#38bdf8] opacity-100'
                      : 'opacity-0'
                  }`}
                />
                <Icon
                  aria-hidden={true}
                  className={`w-[18px] h-[18px] shrink-0 transition-transform ${
                    isActive ? 'stroke-[2.25]' : 'stroke-[1.85]'
                  }`}
                />
                <span
                  className={`text-[10.5px] leading-none tracking-tight whitespace-nowrap ${
                    isActive ? 'font-semibold' : 'font-medium'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
        {onOpenPortfolio && (
          <button
            type="button"
            data-testid="mobile-nav-portfolio"
            aria-label="Open Portfolio & CAS Tracker"
            aria-current={activeView === 'portfolio' ? 'page' : undefined}
            onClick={() => {
              manualLockUntilRef.current = Date.now() + 800;
              onOpenPortfolio();
            }}
            className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] h-full px-1.5 border-l border-slate-200/80 dark:border-white/[0.08] transition-colors active:scale-[0.96] cursor-pointer shrink-0 ${
              activeView === 'portfolio'
                ? 'text-[#2563eb] dark:text-[#38bdf8]'
                : 'text-slate-500 dark:text-[#94a3b8] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Briefcase aria-hidden={true} className="w-[17px] h-[17px] shrink-0 stroke-[1.9]" />
            <span className="text-[10px] leading-none tracking-tight whitespace-nowrap font-medium">
              Portfolio
            </span>
          </button>
        )}
        {onOpenBacktest && (
          <button
            type="button"
            data-testid="mobile-nav-backtest"
            aria-label="Open Backtester Lab"
            aria-current={activeView === 'backtest' ? 'page' : undefined}
            onClick={() => {
              manualLockUntilRef.current = Date.now() + 800;
              onOpenBacktest();
            }}
            className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] h-full px-1.5 border-l border-slate-200/80 dark:border-white/[0.08] transition-colors active:scale-[0.96] cursor-pointer shrink-0 ${
              activeView === 'backtest'
                ? 'text-[#2563eb] dark:text-[#38bdf8]'
                : 'text-slate-500 dark:text-[#94a3b8] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <FlaskConical aria-hidden={true} className="w-[17px] h-[17px] shrink-0 stroke-[1.9]" />
            <span className="text-[10px] leading-none tracking-tight whitespace-nowrap font-medium">
              Backtest
            </span>
          </button>
        )}
        <button
          type="button"
          data-testid="mobile-nav-exchanges"
          aria-label="Jump to Global Exchanges & 3D World Hubs"
          onClick={() => handleSelect('markets', 'global-exchanges-globe')}
          className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] h-full px-2 border-l border-slate-200/80 dark:border-white/[0.08] transition-colors active:scale-[0.96] cursor-pointer shrink-0 ${
            observedSectionId === 'global-exchanges-globe' && activeView === 'frontend'
              ? 'text-[#2563eb] dark:text-[#38bdf8]'
              : 'text-slate-500 dark:text-[#94a3b8] hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Globe2 aria-hidden={true} className="w-[18px] h-[18px] shrink-0 stroke-[1.85]" />
          <span className="text-[10px] leading-none tracking-tight whitespace-nowrap font-medium">
            Globes
          </span>
        </button>
      </div>
    </nav>
  );
};
