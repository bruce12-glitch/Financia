#!/usr/bin/env bash
# ==============================================================================
# Financia — Modular Multi-Commit GitHub Push Script (Waves 4, 5, 6 & 7)
# ==============================================================================
# Splits all Wave 4–7 changes into 10 clean, atomic Conventional Commits instead
# of a single mass commit. Never touches untracked secrets (.env) or binaries.
#
# Usage:
#   bash scripts/push-modular-commits.sh --dry-run      # Preview commit groups
#   bash scripts/push-modular-commits.sh --execute      # Create 10 local commits
#   bash scripts/push-modular-commits.sh --execute --push   # Commit & push origin main
# ==============================================================================

set -euo pipefail

MODE="dry-run"
DO_PUSH="false"
REMOTE="${GIT_REMOTE:-origin}"
BRANCH="${GIT_BRANCH:-main}"

for arg in "$@"; do
  case "$arg" in
    --dry-run) MODE="dry-run" ;;
    --execute) MODE="execute" ;;
    --push) DO_PUSH="true" ;;
    *)
      echo "Unknown flag: $arg" >&2
      echo "Usage: bash scripts/push-modular-commits.sh [--dry-run | --execute] [--push]" >&2
      exit 1
      ;;
  esac
done

if [[ "$MODE" == "execute" ]] && ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "ERROR: Not inside a Git repository. Clone https://github.com/bruce12-glitch/Financia.git first and copy updated files into it before running --execute." >&2
  exit 1
fi

commit_group() {
  local message="$1"
  shift
  local existing=()
  for path in "$@"; do
    if [[ -e "$path" ]]; then
      existing+=("$path")
    fi
  done

  if [[ "${#existing[@]}" -eq 0 ]]; then
    echo "[SKIP] $message (no matching paths present)"
    return 0
  fi

  if [[ "$MODE" == "dry-run" ]]; then
    echo "------------------------------------------------------------------"
    echo "[COMMIT] $message"
    for p in "${existing[@]}"; do
      echo "  + $p"
    done
    return 0
  fi

  git add -- "${existing[@]}"
  if git diff --cached --quiet; then
    echo "[UNCHANGED] $message"
    return 0
  fi
  git commit -m "$message"
  echo "[COMMITTED] $message"
}

echo "Financia Modular Commit Runner (mode=$MODE, remote=$REMOTE, branch=$BRANCH)"

# 1. Wave 4 — Pure Indian FIFO Ledger, XIRR & Tax/Exit-Load Engines
commit_group "feat(portfolio): add Indian FIFO ledger, XIRR & STCG/LTCG exit-load engines" \
  frontend/utils/portfolioLedgerEngine.ts \
  frontend/utils/portfolioLedgerEngine.test.ts \
  frontend/utils/xirrEngine.ts \
  frontend/utils/xirrEngine.test.ts \
  frontend/utils/taxAndExitLoadEngine.ts \
  frontend/utils/taxAndExitLoadEngine.test.ts \
  .env.example

# 2. Wave 4 — Authenticated Portfolio Ledger API, UI & Chart Average-Cost Overlay
commit_group "feat(portfolio-api): add authenticated portfolio ledger endpoints & chart overlays" \
  backend/routes/workspaceRoutes.ts \
  backend/services/persistenceService.ts \
  backend/middleware/securityMiddleware.ts \
  backend/services/auditLogService.ts \
  backend/portfolioLedger.test.ts \
  frontend/components/PortfolioLedgerPanel.tsx \
  frontend/components/PortfolioBenchmarkCard.tsx \
  frontend/components/charts/FinanciaProChart.tsx \
  frontend/components/LiveStockTerminal.tsx

# 3. Wave 5 — Rolling Returns, SEBI Information Ratio & Capture Quadrant Engines + UI
commit_group "feat(analytics): add rolling returns, SEBI Information Ratio & capture quadrant suite" \
  frontend/utils/rollingReturnsEngine.ts \
  frontend/utils/rollingReturnsEngine.test.ts \
  frontend/utils/informationRatioEngine.ts \
  frontend/utils/informationRatioEngine.test.ts \
  frontend/utils/captureRatioEngine.ts \
  frontend/utils/captureRatioEngine.test.ts \
  frontend/components/RollingReturnsPanel.tsx \
  frontend/components/CaptureQuadrantChart.tsx

# 4. Wave 5 — SQLite WAL User Workspace DB, Migration/Backup Scripts & Hardened SQL Inspector
commit_group "feat(storage): migrate user workspace to SQLite WAL & harden read-only SQL inspector" \
  backend/services/userWorkspaceDb.ts \
  backend/services/userWorkspaceDb.test.ts \
  backend/scripts/migrateJsonToSqlite.ts \
  backend/scripts/backupWorkspaceDb.ts \
  backend/sqlInspectorSecurity.test.ts \
  backend/app.ts \
  server/routes.ts \
  e2e/financia.spec.ts

# 5. Wave 6 — Portfolio X-Ray, SEBI 2026 Taxonomy & Monte Carlo SWP Engines + Worker
commit_group "feat(xray): add Portfolio X-Ray look-through, SEBI 2026 taxonomy & Monte Carlo worker" \
  frontend/utils/portfolioXrayEngine.ts \
  frontend/utils/portfolioXrayEngine.test.ts \
  frontend/utils/sebiTaxonomyEngine.ts \
  frontend/utils/sebiTaxonomyEngine.test.ts \
  frontend/utils/monteCarloEngine.ts \
  frontend/utils/monteCarloEngine.test.ts \
  frontend/utils/monteCarloWorker.ts \
  backend/portfolioXray.test.ts

# 6. Wave 6 — X-Ray & Stress-Test UI, SEBI Overlap Guardrail & Native A4 Print Audit
commit_group "feat(xray-ui): mount Portfolio X-Ray, SEBI stress-test card & native A4 print audit" \
  frontend/components/PortfolioXrayPanel.tsx \
  frontend/components/SebiStressTestCard.tsx \
  frontend/components/MonteCarloGoalPlanner.tsx \
  frontend/components/PortfolioAuditPrintView.tsx \
  frontend/components/InvestorToolsWorkbench.tsx \
  frontend/index.css

# 7. Wave 7A — Permanent Sunlit Alpine Astronaut Auth Artwork & Clean Hero Media
commit_group "fix(landing): restore sunlit alpine astronaut meadow artwork & clean hero media sources" \
  public/assets/astronaut-meadow-auth.jpg \
  src/assets/images/astronaut_horizon_meadow_1796376699908.jpg \
  landing/AlpineAuthCanvas.tsx \
  landing/MeadowGrass3D.tsx \
  landing/EarthHeroSection.tsx

# 8. Wave 7B — 11,500+ AMFI SQLite Hydration, FTS5 Full-Text Index & Live NAV Sync
commit_group "feat(catalog): hydrate 11,500+ AMFI schemes with SQLite FTS5 & resilient live NAV sync" \
  backend/catalog/database.ts \
  backend/catalog/v1Routes.ts \
  backend/services/liveNavSyncService.ts \
  backend/catalogHydration.test.ts \
  frontend/services/financiaApiClient.ts

# 9. Wave 7C — Strict SEBI Non-Advisory Terminology & Zero-Showcase Search-First Landing
commit_group "fix(compliance): enforce strict SEBI non-advisory labels & search-first explorer" \
  frontend/utils/taIndicatorsEngine.ts \
  frontend/utils/taIndicatorsEngine.test.ts \
  frontend/utils/screenerEngine.ts \
  frontend/utils/screenerEngine.test.ts \
  frontend/components/TechnicalSummaryGauge.tsx \
  frontend/components/FundDossierCharts.tsx \
  frontend/components/TerminalComparisonWorkbench.tsx \
  frontend/components/FundComparisonMatrix.tsx \
  frontend/components/CompareFundsModal.tsx \
  landing/HeroTickerMarquee.tsx \
  landing/LiveFundExplorerSection.tsx

# 10. Wave 7D — TradingView-Grade Ctrl+K Palette, TanStack 11,500+ Screener Table & Theme Toggle
commit_group "feat(ui): add Ctrl+K 11,500+ scheme Command Palette, TanStack screener table & theme toggle" \
  package.json \
  package-lock.json \
  frontend/components/CommandSearchModal.tsx \
  frontend/components/FullUniverseScreenerTable.tsx \
  frontend/components/FrontendWorkspaceHeader.tsx \
  frontend/components/MutualFundEtfScreenerSection.tsx \
  frontend/components/TerminalIndividualAnalysisPanel.tsx \
  frontend/App.tsx \
  scripts/push-modular-commits.sh

echo "=================================================================="
if [[ "$MODE" == "dry-run" ]]; then
  echo "Dry run complete (10 atomic commit groups verified)."
  echo "Run with --execute to create commits, or --execute --push to push to $REMOTE/$BRANCH."
elif [[ "$DO_PUSH" == "true" ]]; then
  echo "Pushing modular commit history to $REMOTE/$BRANCH..."
  git push "$REMOTE" "$BRANCH"
  echo "Push complete."
else
  echo "All modular commits created locally. Review with 'git log --oneline -n 12', then run 'git push $REMOTE $BRANCH'."
fi
