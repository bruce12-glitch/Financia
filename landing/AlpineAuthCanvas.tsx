import React, { useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { MeadowGrass3D } from './MeadowGrass3D';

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

  const astronautSrc = '/assets/astronaut-meadow-auth.jpg?v=2';

  if (compact) {
    return (
      <div className="relative w-full h-40 rounded-2xl overflow-hidden border border-white/15 bg-gradient-to-b from-[#0C529E] via-[#2C78BA] to-[#2E5422]">
        {!imgFailed && (
          <img
            src={astronautSrc}
            alt="Astronaut gazing across sunlit alpine mountains from a wildflower meadow"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover object-[48%_52%]"
          />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#091810]/65 via-transparent to-[#07264A]/35"
        />
        <div className="absolute inset-0 flex items-end justify-center p-4 text-center">
          <p className="font-display font-bold text-xl text-white tracking-tight drop-shadow-[0_2px_10px_rgba(0,0,0,0.55)]">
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
      className="relative w-full h-full rounded-2xl overflow-hidden select-none bg-gradient-to-b from-[#0A53A4] via-[#4691CF] to-[#2B5320]"
    >
      {/* 1. Photorealistic Sunlit Alpine Horizon & Astronaut Backdrop */}
      {!imgFailed && (
        <img
          src={astronautSrc}
          alt="Astronaut sitting peacefully in a sunlit daisy meadow gazing out over alpine peaks"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className={`absolute inset-0 w-full h-full object-cover object-[48%_52%] transition-transform duration-1000 ${
            paused ? 'scale-100' : 'animate-meadow-breathe'
          }`}
        />
      )}

      {/* 2. Gentle Sky Legibility Scrim + Warm Upper-Right Sunbeam Sheen */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[2]"
        style={{
          background:
            'radial-gradient(ellipse 64% 52% at 90% 14%, rgba(255, 248, 224, 0.24) 0%, transparent 70%), linear-gradient(180deg, rgba(6, 36, 78, 0.34) 0%, rgba(6, 36, 78, 0.04) 28%, transparent 72%, rgba(16, 36, 14, 0.22) 100%)',
        }}
      />

      {/* 3. Real-Time Three.js 3D Animated Sunlit Grass, Daisies & Golden Pollen */}
      <MeadowGrass3D paused={paused} />

      {/* 4. Subtle Lower-Edge Grounding */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-20 z-[5] bg-gradient-to-t from-[#132910]/55 via-[#183314]/15 to-transparent"
      />

      {/* 5. Top Centered Signature Headline */}
      <div className="relative z-10 pt-10 md:pt-12 px-6 text-center pointer-events-none">
        <h2
          className="font-display font-bold text-white tracking-[-0.02em] drop-shadow-[0_2px_14px_rgba(6,36,78,0.55)]"
          style={{ fontSize: 'clamp(1.75rem, 2.5vw, 2.35rem)', lineHeight: 1.15 }}
        >
          Look first / Then leap.
        </h2>
      </div>

      {/* 7. Bottom-Right Subtle Pause/Play Animation Toggle (Solid translucent fill — zero backdrop-blur over WebGL) */}
      <button
        type="button"
        onClick={() => setPaused((prev) => !prev)}
        aria-label={paused ? 'Play 3D meadow animation' : 'Pause 3D meadow animation'}
        aria-pressed={paused}
        className="absolute bottom-4 right-4 z-20 w-8 h-8 rounded-lg bg-[#0D1822]/85 hover:bg-[#162736] border border-white/20 text-white flex items-center justify-center transition-colors cursor-pointer"
      >
        {paused ? <Play className="w-3.5 h-3.5 fill-white" /> : <Pause className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
};
