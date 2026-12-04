import React, { useState } from 'react';
import { Pause, Play } from 'lucide-react';

interface AlpineAuthCanvasProps {
  compact?: boolean;
}

export const AlpineAuthCanvas: React.FC<AlpineAuthCanvasProps> = ({ compact = false }) => {
  const [paused, setPaused] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  });
  const [imgFailed, setImgFailed] = useState<boolean>(false);

  const astronautSrc = '/assets/astronaut-meadow-auth.jpg?v=3';

  if (compact) {
    return (
      <div className="relative w-full h-44 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-gradient-to-b from-[#0C529E] via-[#2C78BA] to-[#2E5422]">
        {!imgFailed && (
          <img
            src={astronautSrc}
            alt="Astronaut gazing across sunlit alpine mountains from a wildflower meadow"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover object-[42%_48%]"
          />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#081524]/70 via-transparent to-[#07264A]/35"
        />
        <div className="absolute inset-0 flex items-end justify-center p-4 text-center">
          <p className="font-display font-bold text-xl text-white tracking-tight drop-shadow-[0_2px_10px_rgba(0,0,0,0.45)]">
            Look first / Then leap.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="alpine-auth-canvas"
      data-animation-paused={paused ? 'true' : 'false'}
      className="relative w-full h-full rounded-[14px] overflow-hidden select-none bg-[#0A3D78]"
    >
      {/* Pure Unobstructed Photorealistic Sunlit Alpine Astronaut Scene */}
      {!imgFailed && (
        <img
          src={astronautSrc}
          alt="Astronaut sitting peacefully in a sunlit daisy meadow gazing out over alpine peaks"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className={`absolute inset-0 w-full h-full object-cover object-[42%_52%] transition-transform duration-1000 ease-out will-change-transform ${
            paused ? 'scale-100' : 'animate-meadow-breathe'
          }`}
        />
      )}

      {/* Measured Editorial Contrast Scrim — Top Sky Legibility & Soft Bottom Grounding */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[2]"
        style={{
          background:
            'linear-gradient(180deg, rgba(6, 28, 62, 0.42) 0%, rgba(6, 28, 62, 0.12) 26%, transparent 56%, rgba(8, 20, 12, 0.45) 100%)',
        }}
      />

      {/* Top Editorial Signature Headline */}
      <div className="relative z-10 pt-10 md:pt-12 px-8 text-center pointer-events-none">
        <h2
          className="font-display font-bold text-white tracking-[-0.025em] [text-wrap:balance] drop-shadow-[0_2px_16px_rgba(6,28,62,0.48)]"
          style={{ fontSize: 'clamp(1.9rem, 2.7vw, 2.55rem)', lineHeight: 1.12 }}
        >
          Look first / Then leap.
        </h2>
        <p className="mt-2.5 text-sm font-medium text-white/90 tracking-[-0.01em] drop-shadow-[0_1px_8px_rgba(6,28,62,0.5)]">
          Institutional Indian Mutual Fund, ETF &amp; Commodity Research
        </p>
      </div>

      {/* Subtle Bottom-Left Caption + Bottom-Right Motion Toggle */}
      <div className="absolute inset-x-0 bottom-0 z-20 px-6 pb-5 flex items-end justify-between gap-4">
        <div className="text-[11.5px] font-mono text-white/80 tracking-wide pointer-events-none drop-shadow-[0_1px_6px_rgba(0,0,0,0.65)]">
          11,500+ AMFI Schemes · Strictly Non-Advisory Analytics
        </div>

        <button
          type="button"
          onClick={() => setPaused((prev) => !prev)}
          aria-label={paused ? 'Play subtle motion' : 'Pause subtle motion'}
          aria-pressed={paused}
          className="w-8 h-8 rounded-[8px] bg-[#0B1726]/75 hover:bg-[#0B1726]/95 border border-white/20 text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          {paused ? <Play className="w-3.5 h-3.5 fill-white" /> : <Pause className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
};
