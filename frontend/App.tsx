import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Volume2, VolumeX, X } from 'lucide-react';
import {
  EarthHeroSection,
  LandingAccessGateSection,
  LiveFundExplorerSection,
  LiveMacroBullionSection,
  RocketFooterSection,
} from '../landing';
import { FrontendWorkspaceHeader } from './components/FrontendWorkspaceHeader';
import { MobileWorkspaceBottomNav } from './components/MobileWorkspaceBottomNav';
import type { TerminalTabId } from './components/LiveStockTerminal';
import { GlobalModals } from './components/GlobalModals';
import { AlertTargetAsset } from './components/SetAlertModal';

const FrontendCapabilityHub = lazy(() =>
  import('./components/FrontendCapabilityHub').then((m) => ({ default: m.FrontendCapabilityHub }))
);
const GlobalExchangesGlobeSection = lazy(() =>
  import('./components/GlobalExchangesGlobeSection').then((m) => ({
    default: m.GlobalExchangesGlobeSection,
  }))
);
const InvestorToolsWorkbench = lazy(() =>
  import('./components/InvestorToolsWorkbench').then((m) => ({ default: m.InvestorToolsWorkbench }))
);
const LiveStockTerminal = lazy(() =>
  import('./components/LiveStockTerminal').then((m) => ({ default: m.LiveStockTerminal }))
);
const MarketSummaryAndIdeas = lazy(() =>
  import('./components/MarketSummaryAndIdeas').then((m) => ({ default: m.MarketSummaryAndIdeas }))
);
const MarketsSections = lazy(() =>
  import('./components/MarketsSections').then((m) => ({ default: m.MarketsSections }))
);
const MutualFundEtfScreenerSection = lazy(() =>
  import('./components/MutualFundEtfScreenerSection').then((m) => ({
    default: m.MutualFundEtfScreenerSection,
  }))
);
const AccountSecurityModal = lazy(() =>
  import('./components/AccountSecurityModal').then((m) => ({ default: m.AccountSecurityModal }))
);
const LegalDisclosuresModal = lazy(() =>
  import('./components/LegalDisclosuresModal').then((m) => ({ default: m.LegalDisclosuresModal }))
);
const CommandSearchModal = lazy(() =>
  import('./components/CommandSearchModal').then((m) => ({ default: m.CommandSearchModal }))
);
const PortfolioTrackerPage = lazy(() =>
  import('./features/portfolio/PortfolioTrackerPage').then((m) => ({
    default: m.PortfolioTrackerPage,
  }))
);
const BacktesterLabPage = lazy(() =>
  import('./features/backtester/BacktesterLabPage').then((m) => ({
    default: m.BacktesterLabPage,
  }))
);

function SectionChunkFallback({ label }: { label: string }) {
  return (
    <div className="max-w-[1320px] mx-auto px-4 md:px-6 py-10">
      <div className="rounded-[12px] border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1220] p-6 animate-pulse">
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
          Loading {label}…
        </div>
      </div>
    </div>
  );
}
import { INITIAL_STOCKS } from './data/marketData';
import { ALL_SEARCHABLE_SYMBOLS } from './data/tradingViewData';
import {
  evaluateAlertTrigger,
  loadSavedAlerts,
  persistAlerts,
  PriceAlert,
} from './utils/alertEngine';
import {
  ALERT_PRIORITY_META,
  ALERT_SOUND_CATALOG,
  AlertAudioPreferences,
  loadAlertAudioPreferences,
  normalizeAlertPriority,
  persistAlertAudioPreferences,
  playPriorityAlertTone,
} from './utils/alertSoundEngine';
import {
  AuthMode,
  AuthSession,
  clearAuthSession,
  loadStoredAuthSession,
  persistAuthSession,
} from './utils/authEngine';
import {
  resolveKeyboardShortcutAction,
  ShortcutAction,
} from './utils/keyboardShortcuts';
import { synthesizeCustomTickerReport } from './utils/stockEngine';
import { SCREENER_FUNDS } from './utils/screenerEngine';
import {
  buildTerminalQuoteFromScreenerFund,
  selectPeerComparisonSymbols,
} from './utils/fundIntelligenceEngine';
import { StockQuote } from './types/financia';
import { CommunityIdeaItem, MarketSymbolRow, WireNewsItem } from './types/markets';
import { apiFetch, isJsonResponse } from './services/financiaApiClient';
import { stripBasePath, withBasePath } from './utils/routeHelper';

type AppActiveView = 'landing' | 'frontend' | 'terminal' | 'portfolio' | 'backtest';

function resolveRouteTarget(pathname: string): {
  isAppRoute: boolean;
  view: Exclude<AppActiveView, 'landing'>;
  sectionId: string | null;
  routePath: string;
} {
  const appPath = stripBasePath(pathname);
  if (appPath.startsWith('/terminal')) {
    return { isAppRoute: true, view: 'terminal', sectionId: 'live-terminal', routePath: '/terminal' };
  }
  if (appPath.startsWith('/portfolio')) {
    return { isAppRoute: true, view: 'portfolio', sectionId: 'portfolio', routePath: '/portfolio' };
  }
  if (appPath.startsWith('/backtest')) {
    return { isAppRoute: true, view: 'backtest', sectionId: 'backtest', routePath: '/backtest' };
  }
  if (appPath.startsWith('/screener')) {
    return { isAppRoute: true, view: 'frontend', sectionId: 'mf-etf-screener', routePath: '/screener' };
  }
  if (appPath.startsWith('/frontend') || appPath.startsWith('/workspace')) {
    return { isAppRoute: true, view: 'frontend', sectionId: 'workspace-overview', routePath: '/frontend' };
  }
  return { isAppRoute: false, view: 'frontend', sectionId: null, routePath: '/' };
}

function buildInitialUniverseStocks(): StockQuote[] {
  const byTicker = new Map<string, StockQuote>();
  for (const s of INITIAL_STOCKS) {
    byTicker.set(s.ticker.toUpperCase(), s);
  }
  for (const fund of SCREENER_FUNDS) {
    const key = fund.symbol.toUpperCase();
    if (!byTicker.has(key)) {
      byTicker.set(key, buildTerminalQuoteFromScreenerFund(fund));
    }
  }
  return Array.from(byTicker.values());
}

export default function App() {
  const [stocks, setStocks] = useState<StockQuote[]>(() => buildInitialUniverseStocks());
  const [selectedTicker, setSelectedTicker] = useState<string>('QQQ');
  const [liveFeedActive, setLiveFeedActive] = useState<boolean>(true);

  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem('financia_theme') === 'dark' ? 'dark' : 'light';
    }
    return 'light';
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem('financia_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadStoredAuthSession());
  const [activeView, setActiveView] = useState<AppActiveView>(() => {
    const stored = loadStoredAuthSession();
    if (!stored) return 'landing';
    if (typeof window !== 'undefined') {
      if (window.location.search.includes('view=landing')) return 'landing';
      const target = resolveRouteTarget(window.location.pathname);
      if (target.isAppRoute) return target.view;
    }
    return 'frontend';
  });
  const [terminalTabRequest, setTerminalTabRequest] = useState<{
    tab: TerminalTabId;
    nonce: number;
  }>({ tab: 'individual', nonce: 0 });

  const [signupOpen, setSignupOpen] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const p = params.get('auth');
      if (p === 'signup' || p === 'login') return true;
      if (resolveRouteTarget(window.location.pathname).isAppRoute && !loadStoredAuthSession()) {
        return true;
      }
    }
    return false;
  });
  const [authInitialMode, setAuthInitialMode] = useState<AuthMode>(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search).get('auth');
      if (p === 'login') return 'login';
      if (resolveRouteTarget(window.location.pathname).isAppRoute && !loadStoredAuthSession()) {
        return 'login';
      }
    }
    return 'signup';
  });

  const scrollTimersRef = useRef<Set<number>>(new Set());
  const deletedTempAlertIdsRef = useRef<Set<string>>(new Set());
  const pendingToggleTempIdsRef = useRef<Map<string, boolean>>(new Map());
  const pendingSectionRef = useRef<string | null>(
    typeof window !== 'undefined' ? resolveRouteTarget(window.location.pathname).sectionId : null
  );

  useEffect(() => {
    const timers = scrollTimersRef.current;
    return () => {
      for (const timerId of timers) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const [fxRatesOpen, setFxRatesOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [legalModalState, setLegalModalState] = useState<{
    open: boolean;
    tab: 'privacy' | 'terms' | 'sebi';
  }>({ open: false, tab: 'privacy' });
  const [activeRegion, setActiveRegion] = useState<'IN' | 'GLOBAL'>('IN');
  const [selectedSymbol, setSelectedSymbol] = useState<MarketSymbolRow | null>(null);
  const [selectedNews, setSelectedNews] = useState<WireNewsItem | null>(null);
  const [selectedIdea, setSelectedIdea] = useState<CommunityIdeaItem | null>(null);

  const [alerts, setAlerts] = useState<PriceAlert[]>(() => loadSavedAlerts());
  const [alertAudioPrefs, setAlertAudioPrefs] = useState<AlertAudioPreferences>(() =>
    loadAlertAudioPreferences()
  );
  const [comparisonTickers, setComparisonTickers] = useState<string[]>(() =>
    selectPeerComparisonSymbols('QQQ', SCREENER_FUNDS, 2)
  );
  const [alertTarget, setAlertTarget] = useState<AlertTargetAsset | null>(null);
  const [triggeredBanner, setTriggeredBanner] = useState<{
    alert: PriceAlert;
    soundLabel: string;
    audioPlayed: boolean;
  } | null>(null);

  const syncWorkspaceFromServer = useCallback(async (token: string) => {
    try {
      const [alertsRes, watchlistRes] = await Promise.all([
        apiFetch('/api/alerts', { headers: { Authorization: `Bearer ${token}` } }),
        apiFetch('/api/watchlist', { headers: { Authorization: `Bearer ${token}` } }),
      ]);

      if (alertsRes.ok && isJsonResponse(alertsRes)) {
        const payload = (await alertsRes.json()) as { alerts?: PriceAlert[] };
        if (Array.isArray(payload.alerts)) {
          setAlerts(payload.alerts);
          persistAlerts(payload.alerts);
        }
      }

      if (watchlistRes.ok && isJsonResponse(watchlistRes)) {
        const wlPayload = (await watchlistRes.json()) as {
          watchlist?: {
            primaryTicker?: string;
            comparisonTickers?: string[];
          };
        };
        if (wlPayload.watchlist?.primaryTicker) {
          setSelectedTicker(wlPayload.watchlist.primaryTicker);
        }
        if (
          Array.isArray(wlPayload.watchlist?.comparisonTickers) &&
          wlPayload.watchlist.comparisonTickers.length > 0
        ) {
          setComparisonTickers(wlPayload.watchlist.comparisonTickers);
        }
      }
    } catch {
      // Keep local workspace state gracefully if offline
    }
  }, []);

  // Sync URL with authenticated workspace view & handle browser Back/Forward across root and subpath deployments
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const appPath = stripBasePath(window.location.pathname);
    if (authSession && activeView === 'frontend') {
      if (!appPath.startsWith('/frontend') && !appPath.startsWith('/screener')) {
        window.history.replaceState(null, '', withBasePath('/frontend'));
      }
    } else if (authSession && activeView === 'terminal') {
      if (!appPath.startsWith('/terminal')) {
        window.history.replaceState(null, '', withBasePath('/terminal'));
      }
    } else if (authSession && activeView === 'portfolio') {
      if (!appPath.startsWith('/portfolio')) {
        window.history.replaceState(null, '', withBasePath('/portfolio'));
      }
    } else if (authSession && activeView === 'backtest') {
      if (!appPath.startsWith('/backtest')) {
        window.history.replaceState(null, '', withBasePath('/backtest'));
      }
    } else if (!authSession && resolveRouteTarget(window.location.pathname).isAppRoute) {
      window.history.replaceState(null, '', withBasePath('/'));
    }
  }, [authSession, activeView]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const target = resolveRouteTarget(window.location.pathname);
      if (target.isAppRoute && authSession) {
        setActiveView(target.view);
        if (target.view === 'frontend' && target.sectionId) {
          setActiveSectionHint(target.sectionId);
        }
      } else if (target.isAppRoute && !authSession) {
        pendingSectionRef.current = target.sectionId;
        window.history.replaceState(null, '', withBasePath('/'));
        setActiveView('landing');
        setAuthInitialMode('login');
        setSignupOpen(true);
      } else {
        setActiveView('landing');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [authSession]);

  // Verify stored session against backend on mount; only clear on 401 or explicit JSON { authenticated: false }
  useEffect(() => {
    const stored = loadStoredAuthSession();
    if (!stored?.token) return;
    apiFetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${stored.token}` },
    })
      .then(async (res) => {
        if (res.status === 401) {
          return { invalid: true as const, user: null };
        }
        if (!res.ok || !isJsonResponse(res)) {
          return { invalid: false as const, user: null };
        }
        const data = (await res.json()) as {
          authenticated?: boolean;
          user?: AuthSession['user'] | null;
        };
        if (data.authenticated === false) {
          return { invalid: true as const, user: null };
        }
        return { invalid: false as const, user: data.user ?? null };
      })
      .then(({ invalid, user }) => {
        if (user) {
          const next = { user, token: stored.token };
          setAuthSession(next);
          persistAuthSession(next);
          void syncWorkspaceFromServer(stored.token);
        } else if (invalid) {
          clearAuthSession();
          setAuthSession(null);
          setActiveView('landing');
          if (
            typeof window !== 'undefined' &&
            resolveRouteTarget(window.location.pathname).isAppRoute
          ) {
            window.history.replaceState(null, '', withBasePath('/'));
          }
        }
      })
      .catch(() => {
        // Keep local stored session seamlessly
      });
  }, [syncWorkspaceFromServer]);

  // Persist user price alerts & acoustic preferences across sessions
  useEffect(() => {
    persistAlerts(alerts);
  }, [alerts]);

  useEffect(() => {
    persistAlertAudioPreferences(alertAudioPrefs);
  }, [alertAudioPrefs]);

  const [activeSectionHint, setActiveSectionHint] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const target = resolveRouteTarget(window.location.pathname);
      if (target.view === 'frontend' && target.sectionId) {
        return target.sectionId;
      }
    }
    return 'workspace-overview';
  });

  const scrollToSectionWithRetry = useCallback((sectionId: string, attemptsLeft = 12) => {
    const resolvedId = sectionId === 'live-nav-explorer' ? 'live-explorer' : sectionId;
    const el = document.getElementById(resolvedId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    if (attemptsLeft > 0) {
      const id = window.setTimeout(() => {
        scrollTimersRef.current.delete(id);
        scrollToSectionWithRetry(resolvedId, attemptsLeft - 1);
      }, 50);
      scrollTimersRef.current.add(id);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const enterFrontend = useCallback(
    (targetSectionId?: string | null) => {
      const resolvedId =
        targetSectionId === 'live-nav-explorer' ? 'live-explorer' : targetSectionId;
      setActiveView('frontend');
      setActiveSectionHint(resolvedId || 'workspace-overview');
      if (typeof window !== 'undefined') {
        const appPath = stripBasePath(window.location.pathname);
        const desiredRoute =
          resolvedId === 'mf-etf-screener' ? '/screener' : '/frontend';
        if (!appPath.startsWith(desiredRoute)) {
          window.history.pushState(null, '', withBasePath(desiredRoute));
        }
      }
      const id = window.setTimeout(() => {
        scrollTimersRef.current.delete(id);
        if (resolvedId && resolvedId !== 'workspace-overview') {
          scrollToSectionWithRetry(resolvedId);
          return;
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }, 60);
      scrollTimersRef.current.add(id);
    },
    [scrollToSectionWithRetry]
  );

  const enterTerminal = useCallback((initialTab: TerminalTabId = 'individual') => {
    setActiveView('terminal');
    setTerminalTabRequest((prev) => ({ tab: initialTab, nonce: prev.nonce + 1 }));
    if (
      typeof window !== 'undefined' &&
      !stripBasePath(window.location.pathname).startsWith('/terminal')
    ) {
      window.history.pushState(null, '', withBasePath('/terminal'));
    }
    const id = window.setTimeout(() => {
      scrollTimersRef.current.delete(id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 40);
    scrollTimersRef.current.add(id);
  }, []);

  const enterPortfolio = useCallback(() => {
    setActiveView('portfolio');
    if (
      typeof window !== 'undefined' &&
      !stripBasePath(window.location.pathname).startsWith('/portfolio')
    ) {
      window.history.pushState(null, '', withBasePath('/portfolio'));
    }
    const id = window.setTimeout(() => {
      scrollTimersRef.current.delete(id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 40);
    scrollTimersRef.current.add(id);
  }, []);

  const enterBacktest = useCallback(() => {
    setActiveView('backtest');
    if (
      typeof window !== 'undefined' &&
      !stripBasePath(window.location.pathname).startsWith('/backtest')
    ) {
      window.history.pushState(null, '', withBasePath('/backtest'));
    }
    const id = window.setTimeout(() => {
      scrollTimersRef.current.delete(id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 40);
    scrollTimersRef.current.add(id);
  }, []);

  const switchToLanding = useCallback(() => {
    setActiveView('landing');
    if (typeof window !== 'undefined' && resolveRouteTarget(window.location.pathname).isAppRoute) {
      window.history.pushState(null, '', withBasePath('/'));
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleAuthenticated = useCallback(
    (session: AuthSession) => {
      setAuthSession(session);
      persistAuthSession(session);
      setSignupOpen(false);
      void syncWorkspaceFromServer(session.token);
      const target = pendingSectionRef.current;
      pendingSectionRef.current = null;
      if (target === 'live-terminal') {
        enterTerminal('individual');
      } else if (target === 'portfolio') {
        enterPortfolio();
      } else if (target === 'backtest') {
        enterBacktest();
      } else {
        enterFrontend(target);
      }
    },
    [enterBacktest, enterFrontend, enterPortfolio, enterTerminal, syncWorkspaceFromServer]
  );

  const handleSignOut = useCallback(async () => {
    const token = authSession?.token;
    pendingSectionRef.current = null;
    clearAuthSession();
    setAuthSession(null);
    setAlerts([]);
    setTriggeredBanner(null);
    setSecurityModalOpen(false);
    setActiveView('landing');
    if (typeof window !== 'undefined' && resolveRouteTarget(window.location.pathname).isAppRoute) {
      window.history.pushState(null, '', withBasePath('/'));
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    try {
      await apiFetch('/api/auth/logout', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    } catch {
      // Non-fatal
    }
  }, [authSession?.token]);

  const handleJumpToSection = useCallback(
    (sectionId: string) => {
      if (sectionId === 'live-terminal') {
        if (!authSession) {
          pendingSectionRef.current = 'live-terminal';
          setAuthInitialMode('login');
          setSignupOpen(true);
          return;
        }
        enterTerminal('individual');
        return;
      }

      const frontendSections = new Set([
        'workspace-overview',
        'mf-etf-screener',
        'market-summary',
        'markets',
        'sip-tools-workbench',
        'forex-section',
        'economy-section',
        'global-exchanges-globe',
      ]);

      if (frontendSections.has(sectionId)) {
        if (!authSession) {
          pendingSectionRef.current = sectionId;
          setAuthInitialMode('login');
          setSignupOpen(true);
          return;
        }
        if (activeView !== 'frontend') {
          enterFrontend(sectionId);
          return;
        }
        setActiveSectionHint(sectionId);
      }

      const targetDomId = sectionId === 'live-nav-explorer' ? 'live-explorer' : sectionId;
      const el = document.getElementById(targetDomId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
      }
    },
    [authSession, activeView, enterFrontend, enterTerminal]
  );

  const executeShortcutAction = useCallback(
    (action: ShortcutAction) => {
      switch (action.type) {
        case 'open-search':
          setShortcutsOpen(false);
          setSearchOpen(true);
          break;
        case 'toggle-help':
          setSearchOpen(false);
          setShortcutsOpen((prev) => !prev);
          break;
        case 'close-modals':
          setSearchOpen(false);
          setSignupOpen(false);
          setFxRatesOpen(false);
          setShortcutsOpen(false);
          setAlertTarget(null);
          setSelectedSymbol(null);
          setSelectedNews(null);
          setSelectedIdea(null);
          break;
        case 'jump-section':
          setShortcutsOpen(false);
          handleJumpToSection(action.sectionId);
          break;
        case 'toggle-live-feed':
          setLiveFeedActive((prev) => !prev);
          break;
      }
    },
    [handleJumpToSection]
  );

  // Global keyboard shortcuts (?, /, Ctrl+K, Esc, section jumps, telemetry toggle)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const action = resolveKeyboardShortcutAction(e);
      if (!action) return;
      e.preventDefault();
      executeShortcutAction(action);
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [executeShortcutAction]);

  // Periodic live quote refresh via backend telemetry (paused when hidden or on landing; zero random jitter)
  useEffect(() => {
    if (!liveFeedActive || !authSession || activeView === 'landing') return;
    let cancelled = false;

    const refreshActiveQuote = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await apiFetch(
          `/api/funds/analyze?ticker=${encodeURIComponent(selectedTicker)}`
        );
        if (cancelled || !res.ok || !isJsonResponse(res)) return;
        const data = (await res.json()) as { stock?: StockQuote };
        if (cancelled || !data?.stock) return;
        const fresh = data.stock;
        setStocks((prev) =>
          prev.map((s) => (s.ticker.toUpperCase() === fresh.ticker.toUpperCase() ? fresh : s))
        );
      } catch {
        // Retain last verified quote silently
      }
    };

    const timer = window.setInterval(() => {
      void refreshActiveQuote();
    }, 30_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [liveFeedActive, authSession, activeView, selectedTicker]);

  useEffect(() => {
    if (authSession && activeView === 'frontend' && pendingSectionRef.current === 'mf-etf-screener') {
      pendingSectionRef.current = null;
      scrollToSectionWithRetry('mf-etf-screener');
    }
  }, [authSession, activeView, scrollToSectionWithRetry]);

  // Evaluate armed price alerts against live stock ticks & play priority-routed acoustic cues
  useEffect(() => {
    if (alerts.length === 0) return;
    let newlyTriggered: PriceAlert | null = null;
    const updated = alerts.map((alert) => {
      const matchingStock = stocks.find((s) => s.ticker === alert.ticker);
      if (matchingStock && evaluateAlertTrigger(alert, matchingStock.price)) {
        newlyTriggered = { ...alert, triggered: true };
        return newlyTriggered;
      }
      return alert;
    });
    if (newlyTriggered) {
      const firedAlert = newlyTriggered as PriceAlert;
      setAlerts(updated);
      if (authSession?.token && !firedAlert.id.startsWith('alrt-')) {
        void apiFetch(`/api/alerts/${encodeURIComponent(firedAlert.id)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authSession.token}`,
          },
          body: JSON.stringify({ triggered: true }),
        }).catch(() => {});
      }
      const priority = normalizeAlertPriority(firedAlert.priority);
      const toneResult = firedAlert.notificationsEnabled
        ? playPriorityAlertTone(priority, alertAudioPrefs)
        : { played: false, profile: 'muted' as const };
      setTriggeredBanner({
        alert: firedAlert,
        soundLabel: ALERT_SOUND_CATALOG[toneResult.profile].label,
        audioPlayed: toneResult.played,
      });
    }
  }, [stocks, alerts, alertAudioPrefs, authSession?.token]);

  // Enrich active asset with live AMFI MFAPI / Marketstack / Binance backend data (skip overwriting rich 20-fund catalog quotes unless numeric AMFI code)
  useEffect(() => {
    const isRichCatalog = SCREENER_FUNDS.some(
      (f) => f.symbol.toUpperCase() === selectedTicker.toUpperCase()
    );
    if (isRichCatalog) return;
    let cancelled = false;
    apiFetch(`/api/funds/analyze?ticker=${encodeURIComponent(selectedTicker)}`)
      .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
      .then((data: { stock?: StockQuote } | null) => {
        if (cancelled || !data?.stock) return;
        const enriched = data.stock;
        setStocks((prev) =>
          prev.map((s) => (s.ticker === enriched.ticker ? enriched : s))
        );
      })
      .catch(() => {
        // Keep seeded data silently
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTicker]);

  const handleToggleRegion = useCallback(() => {
    setActiveRegion((prev) => (prev === 'IN' ? 'GLOBAL' : 'IN'));
  }, []);

  const persistWatchlistToServer = useCallback(
    (primary: string, comparison: string[]) => {
      const token = authSession?.token;
      if (!token) return;
      void apiFetch('/api/watchlist', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          primaryTicker: primary,
          comparisonTickers: comparison,
        }),
      }).catch(() => {
        // Non-fatal
      });
    },
    [authSession?.token]
  );

  const handleAnalyzeCustomTicker = useCallback(
    async (rawTicker: string, _agentMode: 'antigravity' | 'perseus') => {
      const normalized = rawTicker.trim().toUpperCase();
      if (!normalized) return;

      // Hydrate synchronously from the full 20-fund institutional Screener catalog when matched
      const catalogMatch = SCREENER_FUNDS.find(
        (f) => f.symbol.toUpperCase() === normalized || f.id.toUpperCase() === normalized
      );
      if (catalogMatch) {
        const richQuote = buildTerminalQuoteFromScreenerFund(catalogMatch);
        setStocks((prev) => {
          const exists = prev.some((s) => s.ticker === richQuote.ticker);
          if (exists) {
            return prev.map((s) => (s.ticker === richQuote.ticker ? richQuote : s));
          }
          return [richQuote, ...prev.slice(0, 9)];
        });
        setSelectedTicker(richQuote.ticker);
        persistWatchlistToServer(richQuote.ticker, comparisonTickers);
        return;
      }

      try {
        const res = await apiFetch(`/api/funds/analyze?ticker=${encodeURIComponent(normalized)}`);
        if (res.ok && isJsonResponse(res)) {
          const data = (await res.json()) as { stock?: StockQuote };
          if (data.stock) {
            const analyzedStock = data.stock;
            setStocks((prev) => {
              const exists = prev.some((s) => s.ticker === analyzedStock.ticker);
              if (exists) {
                return prev.map((s) => (s.ticker === analyzedStock.ticker ? analyzedStock : s));
              }
              return [analyzedStock, ...prev.slice(0, 9)];
            });
            setSelectedTicker(analyzedStock.ticker);
            persistWatchlistToServer(analyzedStock.ticker, comparisonTickers);
            return;
          }
        }
      } catch {
        // Offline / fallback path handled seamlessly below
      }

      const synthesized = synthesizeCustomTickerReport(normalized, stocks);
      setStocks((prev) => {
        const exists = prev.some((s) => s.ticker === synthesized.ticker);
        if (exists) return prev;
        return [synthesized, ...prev.slice(0, 9)];
      });
      setSelectedTicker(synthesized.ticker);
      persistWatchlistToServer(synthesized.ticker, comparisonTickers);
    },
    [stocks, comparisonTickers, persistWatchlistToServer]
  );

  const handleOpenInTerminal = useCallback(
    async (ticker: string, customPeers?: string[], initialTab: TerminalTabId = 'individual') => {
      const normalized = ticker.trim().toUpperCase();
      if (!normalized) return;
      const peers =
        customPeers && customPeers.length > 0
          ? customPeers.map((p) => p.trim().toUpperCase()).filter((p) => p && p !== normalized)
          : selectPeerComparisonSymbols(normalized, SCREENER_FUNDS, 2);
      setComparisonTickers(peers);
      setSelectedSymbol(null);
      if (!authSession) {
        void handleAnalyzeCustomTicker(normalized, 'perseus');
        pendingSectionRef.current = 'live-terminal';
        setAuthInitialMode('login');
        setSignupOpen(true);
        return;
      }
      enterTerminal(initialTab);
      await handleAnalyzeCustomTicker(normalized, 'perseus');
    },
    [authSession, enterTerminal, handleAnalyzeCustomTicker]
  );

  const handleSelectHeroTicker = useCallback(
    (lookupSymbol: string) => {
      const normalized = lookupSymbol.toUpperCase();
      if (normalized === 'SCREENER') {
        const el = document.getElementById('live-explorer');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth' });
          return;
        }
      }
      const matched = ALL_SEARCHABLE_SYMBOLS.find(
        (item) => item.symbol.toUpperCase() === normalized
      );
      if (matched) {
        setSelectedSymbol(matched);
      } else {
        void handleOpenInTerminal(normalized);
      }
    },
    [handleOpenInTerminal]
  );

  const handleSelectPrimaryTicker = useCallback(
    (ticker: string) => {
      const normalized = ticker.trim().toUpperCase();
      setSelectedTicker(normalized);
      persistWatchlistToServer(normalized, comparisonTickers);
    },
    [comparisonTickers, persistWatchlistToServer]
  );

  const handleComparisonTickersChange = useCallback(
    (nextTickers: string[]) => {
      setComparisonTickers(nextTickers);
      persistWatchlistToServer(selectedTicker, nextTickers);
    },
    [selectedTicker, persistWatchlistToServer]
  );

  const handleSaveAlert = useCallback(
    (draft: Omit<PriceAlert, 'id' | 'createdAt'>) => {
      const tempId = `alrt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const next: PriceAlert = {
        ...draft,
        id: tempId,
        createdAt: new Date().toISOString(),
      };
      setAlerts((prev) => [next, ...prev]);

      const token = authSession?.token;
      if (!token) return;

      void apiFetch('/api/alerts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(draft),
      })
        .then((res) => (res.ok && isJsonResponse(res) ? res.json() : null))
        .then((data: { alert?: PriceAlert } | null) => {
          const savedAlert = data?.alert;
          if (!savedAlert) return;

          if (deletedTempAlertIdsRef.current.has(tempId)) {
            deletedTempAlertIdsRef.current.delete(tempId);
            setAlerts((prev) => prev.filter((item) => item.id !== tempId && item.id !== savedAlert.id));
            void apiFetch(`/api/alerts/${encodeURIComponent(savedAlert.id)}`, {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${token}` },
            }).catch(() => {});
            return;
          }

          const queuedToggle = pendingToggleTempIdsRef.current.get(tempId);
          pendingToggleTempIdsRef.current.delete(tempId);
          const mergedAlert =
            queuedToggle !== undefined
              ? { ...savedAlert, notificationsEnabled: queuedToggle }
              : savedAlert;

          setAlerts((prev) =>
            prev.map((item) => (item.id === tempId ? mergedAlert : item))
          );

          if (queuedToggle !== undefined) {
            void apiFetch(`/api/alerts/${encodeURIComponent(savedAlert.id)}`, {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ notificationsEnabled: queuedToggle }),
            }).catch(() => {});
          }
        })
        .catch(() => {
          // Keep optimistic local alert
        });
    },
    [authSession?.token]
  );

  const handleDeleteAlert = useCallback(
    (id: string) => {
      if (id.startsWith('alrt-')) {
        deletedTempAlertIdsRef.current.add(id);
      }
      setAlerts((prev) => prev.filter((item) => item.id !== id));
      const token = authSession?.token;
      if (!token || id.startsWith('alrt-')) return;
      void apiFetch(`/api/alerts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {
        // Non-fatal
      });
    },
    [authSession?.token]
  );

  const handleToggleAlertNotification = useCallback(
    (id: string) => {
      const target = alerts.find((item) => item.id === id);
      if (!target) return;
      const nextEnabled = !target.notificationsEnabled;
      setAlerts((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, notificationsEnabled: nextEnabled } : item
        )
      );
      if (id.startsWith('alrt-')) {
        pendingToggleTempIdsRef.current.set(id, nextEnabled);
        return;
      }
      const token = authSession?.token;
      if (!token) return;
      void apiFetch(`/api/alerts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ notificationsEnabled: nextEnabled }),
      }).catch(() => {
        // Non-fatal
      });
    },
    [alerts, authSession?.token]
  );

  const showAuthenticatedShell = Boolean(
    authSession &&
      (activeView === 'frontend' ||
        activeView === 'terminal' ||
        activeView === 'portfolio' ||
        activeView === 'backtest')
  );
  const showTerminalWorkspace = Boolean(authSession && activeView === 'terminal');
  const showPortfolioWorkspace = Boolean(authSession && activeView === 'portfolio');
  const showBacktestWorkspace = Boolean(authSession && activeView === 'backtest');

  return (
    <div
      className={`min-h-screen bg-white dark:bg-[#050914] text-[#0d253d] dark:text-slate-100 flex flex-col ${
        showAuthenticatedShell ? 'pb-[calc(3.75rem+env(safe-area-inset-bottom))] lg:pb-0' : ''
      }`}
    >
      {showAuthenticatedShell && authSession ? (
        <>
          <FrontendWorkspaceHeader
            currentUser={authSession.user}
            activeView={
              showTerminalWorkspace
                ? 'terminal'
                : showPortfolioWorkspace
                ? 'portfolio'
                : showBacktestWorkspace
                ? 'backtest'
                : 'frontend'
            }
            activeRegion={activeRegion}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            savedAlertsCount={alerts.length}
            alertAudioEnabled={alertAudioPrefs.masterEnabled}
            onToggleRegion={handleToggleRegion}
            onJumpToSection={handleJumpToSection}
            onOpenTerminal={() => enterTerminal('individual')}
            onOpenFrontend={() => enterFrontend('workspace-overview')}
            onOpenPortfolio={enterPortfolio}
            onOpenBacktest={enterBacktest}
            onOpenSearch={() => setSearchOpen(true)}
            onOpenAudioAlerts={() => {
              const active = stocks.find((s) => s.ticker === selectedTicker) || stocks[0];
              setAlertTarget({
                ticker: active.ticker,
                name: active.name,
                currentPrice: active.price,
                unit: active.currencyUnit || 'INR',
                initialTab: 'audio',
              });
            }}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onOpenAccountSecurity={() => setSecurityModalOpen(true)}
            onSwitchToLanding={switchToLanding}
            onSignOut={handleSignOut}
          />

          {showTerminalWorkspace ? (
            <main id="terminal-section" data-testid="terminal-workspace" className="flex-1">
              {/* Separate Dedicated Multi-Fund Analysis, Comparison, Allocator & Bulk Data Terminal (/terminal) */}
              <Suspense fallback={<SectionChunkFallback label="Dedicated Analysis Terminal" />}>
                <LiveStockTerminal
                  stocks={stocks}
                  selectedTicker={selectedTicker}
                  onSelectTicker={handleSelectPrimaryTicker}
                  onAnalyzeCustomTicker={handleAnalyzeCustomTicker}
                  liveFeedActive={liveFeedActive}
                  onToggleLiveFeed={() => setLiveFeedActive((prev) => !prev)}
                  alerts={alerts}
                  comparisonTickers={comparisonTickers}
                  onComparisonTickersChange={handleComparisonTickersChange}
                  initialTab={terminalTabRequest.tab}
                  tabRequestNonce={terminalTabRequest.nonce}
                  onBackToWorkspace={() => enterFrontend('workspace-overview')}
                  authToken={authSession?.token || null}
                  onOpenSetAlert={(stock) =>
                    setAlertTarget({
                      ticker: stock.ticker,
                      name: stock.name,
                      currentPrice: stock.price,
                      unit: stock.currencyUnit || 'INR',
                    })
                  }
                />
              </Suspense>
            </main>
          ) : showPortfolioWorkspace ? (
            <main id="portfolio-section" data-testid="portfolio-workspace" className="flex-1">
              <Suspense fallback={<SectionChunkFallback label="Portfolio & CAS Tracker" />}>
                <PortfolioTrackerPage
                  stocks={stocks}
                  onInspectSymbol={(sym) => handleOpenInTerminal(sym)}
                />
              </Suspense>
            </main>
          ) : showBacktestWorkspace ? (
            <main id="backtest-section" data-testid="backtest-workspace" className="flex-1">
              <Suspense fallback={<SectionChunkFallback label="Backtester Lab" />}>
                <BacktesterLabPage />
              </Suspense>
            </main>
          ) : (
            <main id="frontend-section" data-testid="frontend-workspace" className="flex-1">
              {/* 1. Application Capabilities Hub — Showcases everything Financia does + launches Dedicated Terminal */}
              <Suspense fallback={<SectionChunkFallback label="Capabilities Hub" />}>
                <FrontendCapabilityHub
                  activeRegion={activeRegion}
                  onLaunchTerminal={(tab) => enterTerminal(tab || 'individual')}
                  onJumpToSection={handleJumpToSection}
                  onOpenPortfolio={enterPortfolio}
                  onOpenBacktest={enterBacktest}
                />
              </Suspense>

              {/* 2. Mutual Fund & ETF Screener with Deep 9-Panel Dossier & Interactive Terminal Mode */}
              <Suspense fallback={<SectionChunkFallback label="Mutual Fund & ETF Screener" />}>
                <MutualFundEtfScreenerSection
                  externalSelectedSymbol={selectedTicker}
                  onJumpToAnalysis={handleOpenInTerminal}
                  onJumpToCommunity={() => handleJumpToSection('market-summary')}
                />
              </Suspense>

              {/* 3. Market Summary, ETFs, Gold Allocation, Debt Yields, NFOs & Top Stories */}
              <Suspense fallback={<SectionChunkFallback label="Market Summary & Ideas" />}>
                <MarketSummaryAndIdeas
                  onSelectSymbol={(row) => handleOpenInTerminal(row.symbol)}
                  onSelectNews={setSelectedNews}
                  onSelectIdea={setSelectedIdea}
                  onJumpToAnalysis={handleOpenInTerminal}
                  liveFeedActive={liveFeedActive}
                />
              </Suspense>

              {/* 4. Direct Mutual Funds, Gold & Bullion, Debt Funds, FX Hedging & Macro Inflation */}
              <Suspense fallback={<SectionChunkFallback label="Multi-Asset Markets" />}>
                <MarketsSections
                  onSelectSymbol={(row) => handleOpenInTerminal(row.symbol)}
                  onSelectNews={setSelectedNews}
                  onSelectIdea={setSelectedIdea}
                  onOpenFxRatesModal={() => setFxRatesOpen(true)}
                  onJumpToAnalysis={handleOpenInTerminal}
                />
              </Suspense>

              {/* 5. Step-Up SIP & Direct Plan Savings Calculator + Multi-Asset Portfolio Planner */}
              <Suspense fallback={<SectionChunkFallback label="Investor Planning Workbench" />}>
                <InvestorToolsWorkbench onJumpToAnalysis={handleOpenInTerminal} />
              </Suspense>

              {/* 6. Global Exchanges & Market Hubs Directory */}
              <Suspense fallback={<SectionChunkFallback label="Global Exchanges Directory" />}>
                <GlobalExchangesGlobeSection
                  onJumpToAnalysis={(ticker) => handleOpenInTerminal(ticker, undefined, 'individual')}
                  onCompareExchangeBenchmarks={(primary, peers) =>
                    handleOpenInTerminal(primary, peers, 'compare')
                  }
                />
              </Suspense>
            </main>
          )}

          {/* Thumb-zone Mobile Bottom Navigation Bar (hidden on lg+ desktop viewports) */}
          <MobileWorkspaceBottomNav
            activeView={
              showTerminalWorkspace
                ? 'terminal'
                : showPortfolioWorkspace
                ? 'portfolio'
                : showBacktestWorkspace
                ? 'backtest'
                : 'frontend'
            }
            activeSectionHint={activeSectionHint}
            onOpenFrontend={() => enterFrontend('workspace-overview')}
            onJumpToSection={handleJumpToSection}
            onOpenTerminal={() => enterTerminal('individual')}
            onOpenPortfolio={enterPortfolio}
            onOpenBacktest={enterBacktest}
          />
        </>
      ) : (
        <main data-testid="landing-workspace" className="flex-1">
          {/* 1. Atmospheric Gradient Mesh Hero + Composited Financial Product UI */}
          <EarthHeroSection
            onOpenSearch={() => setSearchOpen(true)}
            onOpenSignup={() => {
              setAuthInitialMode('signup');
              setSignupOpen(true);
            }}
            onOpenLogin={() => {
              setAuthInitialMode('login');
              setSignupOpen(true);
            }}
            onEnterFrontend={() => enterFrontend()}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onJumpToSection={handleJumpToSection}
            onSelectHeroTicker={handleSelectHeroTicker}
            liveFeedActive={liveFeedActive}
            activeRegion={activeRegion}
            onToggleRegion={handleToggleRegion}
            currentUser={authSession?.user || null}
            onSignOut={handleSignOut}
            savedAlertsCount={alerts.length}
          />

          {/* 2. Live AMFI Mutual Fund Screener, Peer Medians & Benchmark NAV Curve */}
          <LiveFundExplorerSection
            onOpenWorkspace={handleJumpToSection}
            onInspectSymbol={handleSelectHeroTicker}
          />

          {/* 3. Live US Treasury Yield Curve & Physical-Backed Spot Gold (PAXG/USDT) */}
          <LiveMacroBullionSection
            onOpenWorkspace={handleJumpToSection}
            onInspectSymbol={handleSelectHeroTicker}
          />

          {/* 4. Honest Workspace Access & Authenticated Terminal Entry */}
          <LandingAccessGateSection
            currentUser={authSession?.user || null}
            onOpenSignup={() => {
              setAuthInitialMode('signup');
              setSignupOpen(true);
            }}
            onOpenLogin={() => {
              setAuthInitialMode('login');
              setSignupOpen(true);
            }}
            onEnterFrontend={() => enterFrontend()}
          />
        </main>
      )}

      {/* Light Editorial Architectural Footer */}
      <RocketFooterSection
        activeRegion={activeRegion}
        onToggleRegion={handleToggleRegion}
        onJumpToSection={handleJumpToSection}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenLegal={(tab) => setLegalModalState({ open: true, tab })}
      />

      {/* Non-blocking Obsidian Institutional Triggered Alert Banner */}
      {triggeredBanner && (() => {
        const priority = normalizeAlertPriority(triggeredBanner.alert.priority);
        const pMeta = ALERT_PRIORITY_META[priority];
        const currencyPrefix =
          (stocks.find((s) => s.ticker === triggeredBanner.alert.ticker)?.currencyUnit || 'INR') ===
          'USD'
            ? '$'
            : '₹';
        return (
          <div
            role="status"
            data-testid="triggered-alert-toast"
            className={`fixed right-4 sm:right-5 z-40 w-[340px] max-w-[calc(100vw-2rem)] rounded-[12px] bg-[#050914] text-white p-4 shadow-2xl border border-white/[0.14] flex items-start gap-3 ${
              showAuthenticatedShell
                ? 'bottom-[calc(4.5rem+env(safe-area-inset-bottom))] lg:bottom-5'
                : 'bottom-5'
            }`}
          >
            <span
              className="w-8 h-8 rounded-[8px] flex items-center justify-center shrink-0 mt-0.5 border border-white/[0.1]"
              style={{ backgroundColor: `${pMeta.accentHex}22`, color: pMeta.accentHex }}
            >
              <Bell className="w-4 h-4" />
            </span>
            <div className="text-xs flex-1 min-w-0">
              <div className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wider">
                <span style={{ color: pMeta.accentHex }} className="font-semibold">
                  {pMeta.label}
                </span>
                <span className="text-white/30">·</span>
                <span className="text-[#94a3b8] inline-flex items-center gap-1">
                  {triggeredBanner.audioPlayed ? (
                    <Volume2 className="w-3 h-3 text-[#38bdf8]" />
                  ) : (
                    <VolumeX className="w-3 h-3 text-[#64748b]" />
                  )}
                  {triggeredBanner.soundLabel}
                </span>
              </div>
              <div className="font-display font-semibold text-sm text-white mt-0.5">
                {triggeredBanner.alert.ticker} threshold crossed
              </div>
              <div className="text-[#cbd5e1] mt-0.5 font-mono tabular-nums">
                {triggeredBanner.alert.condition === 'above' ? 'Above' : 'Below'}{' '}
                {currencyPrefix}
                {triggeredBanner.alert.targetPrice.toFixed(2)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTriggeredBanner(null)}
              aria-label="Dismiss triggered alert notification"
              className="text-[#94a3b8] hover:text-white cursor-pointer p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })()}

      {/* Interactive Modals */}
      {searchOpen && (
        <Suspense fallback={null}>
          <CommandSearchModal
            open={searchOpen}
            onClose={() => setSearchOpen(false)}
            onSelectScheme={(code, mode) => handleOpenInTerminal(code, undefined, mode ?? 'individual')}
          />
        </Suspense>
      )}

      <GlobalModals
        signupOpen={signupOpen}
        authInitialMode={authInitialMode}
        onCloseSignup={() => setSignupOpen(false)}
        onAuthenticated={handleAuthenticated}
        fxRatesOpen={fxRatesOpen}
        onCloseFxRates={() => setFxRatesOpen(false)}
        selectedSymbol={selectedSymbol}
        onSelectSymbol={setSelectedSymbol}
        selectedNews={selectedNews}
        onSelectNews={setSelectedNews}
        selectedIdea={selectedIdea}
        onSelectIdea={setSelectedIdea}
        onOpenInTerminal={handleOpenInTerminal}
        preferDirectTerminal={showAuthenticatedShell}
        alertTarget={alertTarget}
        onOpenAlertTarget={setAlertTarget}
        alerts={alerts}
        audioPrefs={alertAudioPrefs}
        onUpdateAudioPrefs={setAlertAudioPrefs}
        onSaveAlert={handleSaveAlert}
        onDeleteAlert={handleDeleteAlert}
        onToggleAlertNotification={handleToggleAlertNotification}
        shortcutsOpen={shortcutsOpen}
        onCloseShortcuts={() => setShortcutsOpen(false)}
        onTriggerShortcut={executeShortcutAction}
      />

      {securityModalOpen && (
        <Suspense fallback={null}>
          <AccountSecurityModal
            open={securityModalOpen}
            token={authSession?.token || null}
            onClose={() => setSecurityModalOpen(false)}
            onTokenRotated={(nextToken, nextUser) => {
              const nextSession = { token: nextToken, user: nextUser };
              setAuthSession(nextSession);
              persistAuthSession(nextSession);
            }}
            onLogoutAll={() => {
              void handleSignOut();
            }}
          />
        </Suspense>
      )}

      {legalModalState.open && (
        <Suspense fallback={null}>
          <LegalDisclosuresModal
            open={legalModalState.open}
            initialTab={legalModalState.tab}
            onClose={() => setLegalModalState((prev) => ({ ...prev, open: false }))}
          />
        </Suspense>
      )}
    </div>
  );
}
