import { test, expect, type BrowserContext, type Page } from '@playwright/test';

function attachConsoleErrorTrap(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Ignore benign environment noise (missing favicon, disabled HMR websocket, or external 404s)
      if (
        text.includes('favicon.ico') ||
        text.includes('WebSocket') ||
        text.includes('hmr') ||
        text.includes('Failed to load resource: the server responded with a status of 404')
      ) {
        return;
      }
      errors.push(`console.error: ${text}`);
    }
  });
  return errors;
}

async function registerFreshUserViaModal(page: Page, email: string): Promise<void> {
  const modal = page.getByTestId('auth-page-modal');
  await expect(modal).toBeVisible();

  const signupSwitch = modal.getByRole('button', { name: /^sign up$/i });
  if (await signupSwitch.isVisible().catch(() => false)) {
    await signupSwitch.click();
  }

  const continueEmailBtn = modal.getByRole('button', { name: /continue with email/i });
  if (await continueEmailBtn.isVisible().catch(() => false)) {
    await continueEmailBtn.click();
  }

  await modal.getByPlaceholder('Alex Mercer').fill('Wave5 Institutional Analyst');
  await modal.getByPlaceholder('name@domain.com').fill(email);
  await modal.getByPlaceholder('Minimum 8 characters').fill('Financia#2026Strong');
  await modal.locator('button[type="submit"]').click();
  await expect(modal).toBeHidden({ timeout: 25_000 });
}

test.describe.serial('Financia Institutional Research Platform — Wave 5 E2E Gate', () => {
  const runEmail = `e2e.wave5.${Date.now()}@financia.in`;
  let sharedContext: BrowserContext;
  let sharedPage: Page;
  let consoleErrors: string[];

  test.beforeAll(async ({ browser }) => {
    sharedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    sharedPage = await sharedContext.newPage();
    consoleErrors = attachConsoleErrorTrap(sharedPage);
  });

  test.afterAll(async () => {
    await sharedContext?.close();
  });

  test('1. Unauthenticated /terminal deep-link redirects to / and opens Auth modal; signup unlocks /terminal', async () => {
    consoleErrors.length = 0;

    await sharedPage.goto('/terminal');
    // Unauthenticated deep link opens the auth modal and resets URL away from /terminal
    await expect(sharedPage.getByTestId('auth-page-modal')).toBeVisible();
    await expect(sharedPage).toHaveURL(/\/$/);

    // Register a fresh analyst account via the modal — automatically unlocks /terminal
    await registerFreshUserViaModal(sharedPage, runEmail);
    await expect(sharedPage.getByTestId('terminal-workspace')).toBeVisible();
    await expect(sharedPage).toHaveURL(/\/terminal/);

    expect(consoleErrors).toEqual([]);
  });

  test('2. Selecting a scheme hydrates dossier and renders Wave 1 lightweight-charts v5 canvas with zero console errors', async () => {
    consoleErrors.length = 0;

    await expect(sharedPage.getByTestId('terminal-workspace')).toBeVisible();

    // Switch instrument to Parag Parikh Flexi Cap (PPFAS) using the terminal instrument selector
    const instrumentSelect = sharedPage.getByTestId('terminal-instrument-select');
    await expect(instrumentSelect).toBeVisible();
    await instrumentSelect.selectOption('PPFAS');

    // Verify Individual Analysis dossier hydrates for PPFAS
    await expect(sharedPage.getByTestId('terminal-individual-analysis')).toBeVisible();
    await expect(sharedPage.getByTestId('terminal-individual-analysis')).toContainText(
      /Parag Parikh/i
    );

    // Open Chart & Technicals tab and verify Wave 1 lightweight-charts v5 <canvas> renders
    await sharedPage.getByRole('tab', { name: /Chart & Technicals/i }).click();
    const chartCard = sharedPage.getByTestId('terminal-main-chart-card');
    await expect(chartCard).toBeVisible();
    const chartCanvas = chartCard.locator('canvas').first();
    await expect(chartCanvas).toBeVisible();
    const box = await chartCanvas.boundingBox();
    expect(box && box.width > 200 && box.height > 150).toBeTruthy();

    expect(consoleErrors).toEqual([]);
  });

  test('3. Running a nested Wave 3 AND/OR Screener query returns filtered Verified schemes', async () => {
    consoleErrors.length = 0;

    await sharedPage.goto('/frontend');
    await expect(sharedPage.getByTestId('frontend-workspace')).toBeVisible({ timeout: 25_000 });

    const ruleBuilder = sharedPage.getByTestId('screener-rule-builder');
    await ruleBuilder.scrollIntoViewIfNeeded();
    await expect(ruleBuilder).toBeVisible();

    // Add a nested OR/AND group and execute SQLite AST Screener Query
    await sharedPage.getByTestId('screener-add-group-1').click();
    await expect(sharedPage.getByTestId('screener-rule-group-depth-2').first()).toBeVisible();

    // Run SQLite Screener Query
    await sharedPage.getByTestId('screener-run-sql-btn').click();

    await expect(sharedPage.getByTestId('screener-sql-result-summary')).toBeVisible();
    const resultsTable = sharedPage.getByTestId('screener-sql-results-table');
    await expect(resultsTable).toBeVisible();
    const rowCount = await resultsTable.locator('tbody tr').count();
    expect(rowCount).toBeGreaterThan(0);

    // Hygiene filter defaults to Verified Live (excluding stale/quarantined)
    await expect(resultsTable).toContainText(/Verified/i);

    expect(consoleErrors).toEqual([]);
  });

  test('4. Logging a Wave 4 SIP transaction persists across hard reload (user_workspace.db) and computes XIRR', async () => {
    consoleErrors.length = 0;

    // Open Portfolio Ledger tab inside Investor Tools Workbench
    const portfolioTab = sharedPage.getByTestId('workbench-tab-portfolio');
    await portfolioTab.scrollIntoViewIfNeeded();
    await portfolioTab.click();
    await expect(sharedPage.getByTestId('portfolio-ledger-panel')).toBeVisible();

    // Log a SIP transaction for PPFAS (> 180 days ago so annualized XIRR computes cleanly)
    await sharedPage.getByTestId('btn-log-purchase').click();
    await expect(sharedPage.getByTestId('portfolio-tx-form')).toBeVisible();

    await sharedPage.getByTestId('tx-input-type').selectOption('sip');
    await sharedPage.getByTestId('tx-input-scheme-select').selectOption('PPFAS');
    await sharedPage.getByTestId('tx-input-date').fill('2025-04-05');
    await sharedPage.getByTestId('tx-input-nav').fill('72.50');
    await sharedPage.getByTestId('tx-input-amount').fill('25000');
    await sharedPage.getByTestId('tx-input-notes').fill('Wave 5 E2E SQLite Persistence SIP');
    await sharedPage.getByTestId('tx-submit-btn').click();

    // Confirm row renders & XIRR KPI card is populated
    await expect(sharedPage.getByTestId('holding-row-PPFAS')).toBeVisible();
    await expect(sharedPage.getByTestId('kpi-portfolio-xirr')).toContainText(/%/);

    // Hard browser reload — verifies durability in backend/data/user_workspace.db
    await sharedPage.reload();
    await expect(sharedPage.getByTestId('frontend-workspace')).toBeVisible({ timeout: 25_000 });
    await sharedPage.getByTestId('workbench-tab-portfolio').scrollIntoViewIfNeeded();
    await sharedPage.getByTestId('workbench-tab-portfolio').click();

    await expect(sharedPage.getByTestId('holding-row-PPFAS')).toBeVisible();
    await expect(sharedPage.getByTestId('kpi-portfolio-xirr')).toContainText(/%/);

    expect(consoleErrors).toEqual([]);
  });

  test('5. Opening Rolling Returns & SEBI IR renders populated bucket statistics and Capture Quadrant without errors', async () => {
    consoleErrors.length = 0;

    await sharedPage.goto('/terminal');
    await expect(sharedPage.getByTestId('terminal-workspace')).toBeVisible({ timeout: 25_000 });

    // Scroll to Wave 5 Rolling Returns & SEBI Information Ratio panel inside Individual Analysis
    const rollingPanel = sharedPage.getByTestId('rolling-returns-panel');
    await rollingPanel.scrollIntoViewIfNeeded();
    await expect(rollingPanel).toBeVisible();

    // Verify 3Y default window KPIs, SEBI IR card, and 6 return distribution buckets
    await expect(sharedPage.getByTestId('rolling-kpi-mean')).toContainText(/%/);
    await expect(sharedPage.getByTestId('rolling-kpi-sebi-ir')).toBeVisible();
    const buckets = sharedPage.getByTestId('rolling-distribution-buckets');
    await expect(buckets).toBeVisible();
    await expect(buckets).toContainText('10–15%');
    await expect(buckets).toContainText('> 20%');

    // Toggle to 1Y rolling window and open SEBI methodology disclosure
    await sharedPage.getByTestId('rolling-window-1Y').click();
    await sharedPage.getByTestId('sebi-ir-methodology-toggle').click();
    await expect(sharedPage.getByTestId('sebi-ir-methodology-box')).toContainText(
      'SEBI/HO/IMD/IMD-PoD-2/P/CIR/2025/6'
    );

    // Capture visual screenshot of Wave 5 Rolling Returns & SEBI IR panel
    await rollingPanel.screenshot({ path: '.playwright-cli/wave5-rolling-returns.png' });

    // Switch to Compare Two Funds -> Multi-Fund Studio (2–4) -> Capture Quadrant sub-tab
    await sharedPage.getByRole('tab', { name: /Compare Two Funds/i }).click();
    await sharedPage.getByTestId('terminal-mode-multi').click();
    await sharedPage.getByRole('tab', { name: /Multi-Fund Studio/i }).click();
    const captureTab = sharedPage.getByTestId('compare-subtab-capture');
    await expect(captureTab).toBeVisible();
    await captureTab.click();
    const captureChart = sharedPage.getByTestId('capture-quadrant-chart');
    await expect(captureChart).toBeVisible();
    await expect(captureChart.locator('svg').first()).toBeVisible();
    await captureChart.screenshot({ path: '.playwright-cli/wave5-capture-quadrant.png' });

    expect(consoleErrors).toEqual([]);
  });
});
