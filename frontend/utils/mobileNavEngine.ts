export type MobileNavDestinationId =
  | 'workspace'
  | 'screener'
  | 'markets'
  | 'planner'
  | 'terminal';

export interface MobileNavItemConfig {
  id: MobileNavDestinationId;
  label: string;
  ariaLabel: string;
  sectionId: string;
}

export interface SectionRectMetric {
  sectionId: string;
  top: number;
  bottom: number;
}

export const MOBILE_WORKSPACE_NAV_ITEMS: readonly MobileNavItemConfig[] = [
  {
    id: 'workspace',
    label: 'Workspace',
    ariaLabel: 'Open Workspace overview',
    sectionId: 'workspace-overview',
  },
  {
    id: 'screener',
    label: 'Screener',
    ariaLabel: 'Jump to Mutual Fund and ETF Screener',
    sectionId: 'mf-etf-screener',
  },
  {
    id: 'markets',
    label: 'Markets',
    ariaLabel: 'Jump to Markets and Global Exchanges',
    sectionId: 'market-summary',
  },
  {
    id: 'planner',
    label: 'Planner',
    ariaLabel: 'Jump to SIP and Portfolio Planner',
    sectionId: 'sip-tools-workbench',
  },
  {
    id: 'terminal',
    label: 'Terminal',
    ariaLabel: 'Open Dedicated Fund Terminal',
    sectionId: 'live-terminal',
  },
] as const;

export const SCROLL_SPY_SECTION_IDS: readonly string[] = [
  'workspace-overview',
  'mf-etf-screener',
  'market-summary',
  'markets',
  'forex-section',
  'economy-section',
  'sip-tools-workbench',
  'global-exchanges-globe',
] as const;

const SECTION_TO_TAB_MAP: Record<string, MobileNavDestinationId> = {
  'workspace-overview': 'workspace',
  'mf-etf-screener': 'screener',
  'market-summary': 'markets',
  markets: 'markets',
  'forex-section': 'markets',
  'economy-section': 'markets',
  'sip-tools-workbench': 'planner',
  'global-exchanges-globe': 'markets',
  'live-terminal': 'terminal',
};

/**
 * Resolves which mobile bottom-bar tab should appear active given the current
 * top-level workspace view and the currently active or visible frontend section.
 */
export type WorkspaceViewId = 'frontend' | 'terminal' | 'portfolio' | 'backtest';

export function resolveActiveMobileNavTab(
  activeView: WorkspaceViewId,
  activeSectionId?: string | null
): MobileNavDestinationId {
  if (activeView === 'terminal') {
    return 'terminal';
  }
  if (activeView === 'portfolio') {
    return 'planner';
  }
  if (activeView === 'backtest') {
    return 'screener';
  }
  if (!activeSectionId) {
    return 'workspace';
  }
  return SECTION_TO_TAB_MAP[activeSectionId] ?? 'workspace';
}

/**
 * Deterministically determines which observed DOM section is active based on
 * bounding client rect tops relative to an activation threshold (typically
 * sticky header height + breathing offset).
 */
export function resolveScrollSpySection(
  metrics: readonly SectionRectMetric[],
  activationOffsetPx = 140
): string {
  if (metrics.length === 0) {
    return 'workspace-overview';
  }

  let activeSectionId = metrics[0].sectionId;
  for (const metric of metrics) {
    if (metric.top <= activationOffsetPx) {
      activeSectionId = metric.sectionId;
    } else {
      break;
    }
  }
  return activeSectionId;
}
