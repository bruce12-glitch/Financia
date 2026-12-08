import React, { useEffect, useState } from 'react';
import { AlertCircle, Bot, Lock, RefreshCw, Send, Sparkles } from 'lucide-react';
import {
  fetchAiStatus,
  postAiPortfolio,
  postAiResearch,
  type AiStatusResponse,
} from '../services/financiaApiClient';
import { loadStoredAuthSession } from '../utils/authEngine';

export interface AiResearchCopilotPanelProps {
  variant: 'ticker' | 'portfolio';
  authToken?: string | null;
  ticker?: string;
  instrumentName?: string;
  portfolioName?: string;
  totalNetWorth?: number;
  xirr?: number;
  holdingsSummary?: string;
}

const TICKER_PROMPTS = [
  'Analyze 3Y Sharpe ratio, tail drawdown & fee drag.',
  'Compare risk-adjusted return vs category benchmark.',
  'Review exit load horizon and SEBI classification fit.',
];

const PORTFOLIO_PROMPTS = [
  'Identify AMC over-concentration & hidden stock overlap.',
  'Evaluate weighted TER drag vs passive index alternatives.',
  'Highlight tail drawdown risks and diversification gaps.',
];

export const AiResearchCopilotPanel: React.FC<AiResearchCopilotPanelProps> = ({
  variant,
  authToken,
  ticker,
  instrumentName,
  portfolioName = 'Consolidated X-Ray Portfolio',
  totalNetWorth = 0,
  xirr = 0,
  holdingsSummary = '',
}) => {
  const [aiStatus, setAiStatus] = useState<AiStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [mode, setMode] = useState<'perseus' | 'antigravity'>('perseus');
  const [question, setQuestion] = useState('');
  const [running, setRunning] = useState(false);
  const [responseText, setResponseText] = useState<string>('');
  const [groundingMeta, setGroundingMeta] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [resolvedToken, setResolvedToken] = useState<string | null>(
    () => authToken ?? loadStoredAuthSession()?.token ?? null
  );

  useEffect(() => {
    if (authToken !== undefined) {
      setResolvedToken(authToken);
    } else {
      setResolvedToken(loadStoredAuthSession()?.token ?? null);
    }
  }, [authToken]);

  useEffect(() => {
    const syncAuth = () => {
      if (authToken === undefined) {
        setResolvedToken(loadStoredAuthSession()?.token ?? null);
      }
    };
    window.addEventListener('financia-auth-change', syncAuth);
    return () => window.removeEventListener('financia-auth-change', syncAuth);
  }, [authToken]);

  useEffect(() => {
    let cancelled = false;
    setStatusLoading(true);
    fetchAiStatus()
      .then((res) => {
        if (!cancelled) setAiStatus(res);
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Reset prior ticker output when ticker changes
  useEffect(() => {
    if (variant === 'ticker') {
      setResponseText('');
      setGroundingMeta('');
      setErrorMsg('');
    }
  }, [variant, ticker]);

  const handleAsk = async (promptOverride?: string) => {
    const activeQuestion = (promptOverride ?? question).trim();
    const token = resolvedToken ?? loadStoredAuthSession()?.token ?? null;
    if (!token) {
      setErrorMsg('Sign in to run authenticated Gemini research briefs.');
      return;
    }

    if (variant === 'portfolio' && activeQuestion.length < 3) {
      setErrorMsg('Enter a portfolio question of at least 3 characters.');
      return;
    }

    if (variant === 'ticker' && !ticker?.trim()) {
      setErrorMsg('Select a scheme or ETF ticker first.');
      return;
    }

    setRunning(true);
    setErrorMsg('');

    try {
      if (variant === 'ticker') {
        const res = await postAiResearch({
          token,
          ticker: ticker!.trim(),
          mode,
          question: activeQuestion || undefined,
        });
        if (!res.ok || !res.data) {
          if (res.status === 401) {
            setErrorMsg('Session expired or missing — please sign in to run Gemini research.');
          } else if (res.status === 503 || res.code === 'GEMINI_KEY_MISSING') {
            setErrorMsg(
              'Gemini backend key (GEMINI_API_KEY) is not configured on this server.'
            );
          } else {
            setErrorMsg(res.error || 'Unable to generate Gemini ticker brief.');
          }
          return;
        }
        setResponseText(res.data.analysis);
        setGroundingMeta(`${res.data.source} · Grounded via ${res.data.dataGroundingSource}`);
      } else {
        const res = await postAiPortfolio({
          token,
          portfolioName,
          totalNetWorth,
          xirr,
          holdingsSummary: holdingsSummary || 'No holdings supplied.',
          question: activeQuestion,
        });
        if (!res.ok || !res.data) {
          if (res.status === 401) {
            setErrorMsg('Session expired or missing — please sign in for AI diagnostics.');
          } else if (res.status === 503 || res.code === 'GEMINI_KEY_MISSING') {
            setErrorMsg(
              'Gemini backend key (GEMINI_API_KEY) is not configured on this server.'
            );
          } else {
            setErrorMsg(res.error || 'Unable to generate portfolio brief.');
          }
          return;
        }
        setResponseText(res.data.answer);
        setGroundingMeta(`${res.data.source} · Consolidated Portfolio Context`);
      }
    } finally {
      setRunning(false);
    }
  };

  const quickPrompts = variant === 'ticker' ? TICKER_PROMPTS : PORTFOLIO_PROMPTS;
  const geminiUnconfigured = !statusLoading && aiStatus && !aiStatus.configured;

  return (
    <div
      data-testid={variant === 'ticker' ? 'ai-ticker-copilot' : 'ai-portfolio-copilot'}
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-blue-600/10 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <span>
                {variant === 'ticker'
                  ? `AI Research Copilot${ticker ? ` · ${ticker.toUpperCase()}` : ''}`
                  : 'AI Portfolio X-Ray Copilot'}
              </span>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/70">
                {aiStatus?.model || 'gemini'}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[260px]">
              {variant === 'ticker'
                ? instrumentName || 'Grounded quantitative brief (non-advisory)'
                : `${portfolioName} · Quantitative audit`}
            </div>
          </div>
        </div>

        {variant === 'ticker' && (
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950 text-[10.5px] font-mono">
            <button
              type="button"
              onClick={() => setMode('perseus')}
              className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                mode === 'perseus'
                  ? 'bg-slate-900 dark:bg-blue-600 text-white font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Perseus
            </button>
            <button
              type="button"
              onClick={() => setMode('antigravity')}
              className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                mode === 'antigravity'
                  ? 'bg-slate-900 dark:bg-blue-600 text-white font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Antigravity
            </button>
          </div>
        )}
      </div>

      {/* Environment / Auth Readiness Banners */}
      {!resolvedToken ? (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11.5px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>Sign in with your Financia account to query live Gemini research briefs.</span>
        </div>
      ) : geminiUnconfigured ? (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 px-3 py-2 text-[11.5px] text-slate-600 dark:text-slate-300 flex items-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-500" />
          <span>
            Live AI synthesis requires server <code>GEMINI_API_KEY</code> configuration. Quantitative metrics above remain live.
          </span>
        </div>
      ) : null}

      {/* Preset Prompt Chips */}
      <div className="flex flex-wrap gap-1.5">
        {quickPrompts.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={running}
            onClick={() => {
              setQuestion(preset);
              void handleAsk(preset);
            }}
            className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:border-blue-400 dark:hover:border-blue-500 text-[11px] text-slate-700 dark:text-slate-300 transition-colors cursor-pointer disabled:opacity-50 text-left"
          >
            {preset}
          </button>
        ))}
      </div>

      {/* Input + Submit */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleAsk();
        }}
        className="flex items-center gap-2"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={
            variant === 'ticker'
              ? `Ask Gemini about ${ticker?.toUpperCase() || 'this instrument'}...`
              : 'Ask about diversification, AMC concentration, or TER drag...'
          }
          className="flex-1 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-blue-500"
        />
        <button
          type="submit"
          disabled={running}
          className="h-9 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
        >
          {running ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Send className="w-3.5 h-3.5" />
          )}
          <span>{running ? 'Analyzing...' : 'Ask AI'}</span>
        </button>
      </form>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {responseText && (
        <div
          data-testid="ai-copilot-response"
          className="rounded-lg border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/40 dark:bg-slate-950/80 p-3.5 space-y-2"
        >
          <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-blue-700 dark:text-blue-400">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Sparkles className="w-3 h-3" />
              GEMINI ANALYTICAL BRIEF (NON-ADVISORY)
            </span>
            {groundingMeta && <span className="truncate">{groundingMeta}</span>}
          </div>
          <div className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed max-h-[260px] overflow-y-auto">
            {responseText}
          </div>
        </div>
      )}
    </div>
  );
};
