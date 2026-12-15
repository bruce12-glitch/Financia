import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MOBILE_WORKSPACE_NAV_ITEMS,
  resolveActiveMobileNavTab,
  resolveScrollSpySection,
} from './mobileNavEngine';

test('MOBILE_WORKSPACE_NAV_ITEMS exposes 5 core workspace destinations including Screener and Terminal', () => {
  assert.equal(MOBILE_WORKSPACE_NAV_ITEMS.length, 5);
  const ids = MOBILE_WORKSPACE_NAV_ITEMS.map((item) => item.id);
  assert.deepEqual(ids, ['workspace', 'screener', 'markets', 'planner', 'terminal']);

  const screener = MOBILE_WORKSPACE_NAV_ITEMS.find((item) => item.id === 'screener');
  const terminal = MOBILE_WORKSPACE_NAV_ITEMS.find((item) => item.id === 'terminal');
  assert.equal(screener?.sectionId, 'mf-etf-screener');
  assert.equal(terminal?.sectionId, 'live-terminal');
});

test('resolveActiveMobileNavTab prioritizes terminal, portfolio, and backtest views regardless of last frontend section', () => {
  assert.equal(resolveActiveMobileNavTab('terminal', 'mf-etf-screener'), 'terminal');
  assert.equal(resolveActiveMobileNavTab('terminal', 'workspace-overview'), 'terminal');
  assert.equal(resolveActiveMobileNavTab('terminal', null), 'terminal');
  assert.equal(resolveActiveMobileNavTab('portfolio', 'workspace-overview'), 'planner');
  assert.equal(resolveActiveMobileNavTab('backtest', 'workspace-overview'), 'screener');
});

test('resolveActiveMobileNavTab maps frontend section IDs and sub-sections accurately', () => {
  assert.equal(resolveActiveMobileNavTab('frontend', 'workspace-overview'), 'workspace');
  assert.equal(resolveActiveMobileNavTab('frontend', 'mf-etf-screener'), 'screener');
  assert.equal(resolveActiveMobileNavTab('frontend', 'market-summary'), 'markets');
  assert.equal(resolveActiveMobileNavTab('frontend', 'markets'), 'markets');
  assert.equal(resolveActiveMobileNavTab('frontend', 'forex-section'), 'markets');
  assert.equal(resolveActiveMobileNavTab('frontend', 'economy-section'), 'markets');
  assert.equal(resolveActiveMobileNavTab('frontend', 'global-exchanges-globe'), 'markets');
  assert.equal(resolveActiveMobileNavTab('frontend', 'sip-tools-workbench'), 'planner');
  assert.equal(resolveActiveMobileNavTab('frontend', 'unknown-section'), 'workspace');
  assert.equal(resolveActiveMobileNavTab('frontend', undefined), 'workspace');
});

test('resolveScrollSpySection selects the last section crossing the activation threshold', () => {
  const topOfPage = [
    { sectionId: 'workspace-overview', top: 64, bottom: 720 },
    { sectionId: 'mf-etf-screener', top: 760, bottom: 1920 },
    { sectionId: 'market-summary', top: 1960, bottom: 2900 },
    { sectionId: 'sip-tools-workbench', top: 2940, bottom: 4100 },
  ];
  assert.equal(resolveScrollSpySection(topOfPage, 140), 'workspace-overview');

  const scrolledToScreener = [
    { sectionId: 'workspace-overview', top: -640, bottom: 20 },
    { sectionId: 'mf-etf-screener', top: 96, bottom: 1256 },
    { sectionId: 'market-summary', top: 1296, bottom: 2236 },
    { sectionId: 'sip-tools-workbench', top: 2276, bottom: 3436 },
  ];
  assert.equal(resolveScrollSpySection(scrolledToScreener, 140), 'mf-etf-screener');

  const scrolledToPlanner = [
    { sectionId: 'workspace-overview', top: -2880, bottom: -2220 },
    { sectionId: 'mf-etf-screener', top: -2140, bottom: -980 },
    { sectionId: 'market-summary', top: -940, bottom: 0 },
    { sectionId: 'sip-tools-workbench', top: 120, bottom: 1280 },
  ];
  assert.equal(resolveScrollSpySection(scrolledToPlanner, 140), 'sip-tools-workbench');

  assert.equal(resolveScrollSpySection([], 140), 'workspace-overview');
});
