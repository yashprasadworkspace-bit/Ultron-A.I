import React from 'react';
import type { CouncilMemberId } from '../types/ultron';

interface BadgeProps {
  memberId: CouncilMemberId;
  active?: boolean;
  size?: 'sm' | 'md';
  showEqualizer?: boolean;
}

const BADGE_META: Record<
  CouncilMemberId,
  {
    name: string;
    ring: string;
    glow: string;
    barColor: string;
  }
> = {
  logic: {
    name: 'Logic Checker',
    ring: 'rgba(16, 185, 129, 0.55)',
    glow: '0 0 18px rgba(16, 185, 129, 0.45)',
    barColor: '#34D399',
  },
  challenger: {
    name: 'Critical Challenger',
    ring: 'rgba(168, 85, 247, 0.55)',
    glow: '0 0 18px rgba(168, 85, 247, 0.48)',
    barColor: '#C084FC',
  },
  verifier: {
    name: 'Fact & Code Verifier',
    ring: 'rgba(6, 182, 212, 0.55)',
    glow: '0 0 18px rgba(6, 182, 212, 0.45)',
    barColor: '#22D3EE',
  },
  judge: {
    name: 'Final Judge / Ultron',
    ring: 'rgba(244, 63, 94, 0.6)',
    glow: '0 0 20px rgba(244, 63, 94, 0.48)',
    barColor: '#F59E0B',
  },
  fast: {
    name: 'Ultron Fast',
    ring: 'rgba(56, 189, 248, 0.5)',
    glow: '0 0 16px rgba(56, 189, 248, 0.4)',
    barColor: '#38BDF8',
  },
};

export const EqualizerBars: React.FC<{ color?: string }> = ({ color = '#38BDF8' }) => (
  <span className="inline-flex items-end gap-[2px] h-3.5 px-1" aria-label="Active">
    <span
      className="w-[2.5px] h-3 rounded-full origin-bottom animate-eq-1"
      style={{ backgroundColor: color }}
    />
    <span
      className="w-[2.5px] h-3.5 rounded-full origin-bottom animate-eq-2"
      style={{ backgroundColor: color }}
    />
    <span
      className="w-[2.5px] h-2.5 rounded-full origin-bottom animate-eq-3"
      style={{ backgroundColor: color }}
    />
    <span
      className="w-[2.5px] h-3 rounded-full origin-bottom animate-eq-4"
      style={{ backgroundColor: color }}
    />
  </span>
);

export const CouncilBadge: React.FC<BadgeProps> = ({
  memberId,
  active = false,
  size = 'md',
  showEqualizer = false,
}) => {
  const meta = BADGE_META[memberId] || BADGE_META.fast;
  const dim = size === 'sm' ? 'w-7 h-7' : 'w-9 h-9';
  const svgDim = size === 'sm' ? 'w-5 h-5' : 'w-6 h-6';

  return (
    <div className="inline-flex items-center gap-1.5 shrink-0">
      <div
        className={`relative ${dim} rounded-xl flex items-center justify-center border badge-spring-hover ${
          active ? 'animate-badge-spring' : ''
        }`}
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: active ? meta.ring : 'var(--border-subtle)',
          boxShadow: active ? meta.glow : 'none',
        }}
        title={meta.name}
      >
        {/* GPU-Composited Concentric Audio Glow Rings when active */}
        {active && (
          <>
            <span
              className="absolute -inset-0.5 rounded-[13px] pointer-events-none"
              style={{
                border: `1.5px solid ${meta.ring}`,
                opacity: 0.72,
              }}
              aria-hidden="true"
            />
            <span
              className="absolute -inset-1 rounded-[14px] pointer-events-none animate-audio-ring-inner"
              style={{
                border: `1.5px solid ${meta.ring}`,
              }}
              aria-hidden="true"
            />
            <span
              className="absolute -inset-1 rounded-[14px] pointer-events-none animate-audio-ring-outer"
              style={{
                border: `1px solid ${meta.ring}`,
              }}
              aria-hidden="true"
            />
          </>
        )}

        {/* 1. Logic Checker — Emerald Hexagonal Knot */}
        {memberId === 'logic' && (
          <svg viewBox="0 0 28 28" className={svgDim} fill="none" aria-hidden="true">
            <polygon
              points="14,2.5 24,8.2 24,19.8 14,25.5 4,19.8 4,8.2"
              stroke="#10B981"
              strokeWidth="1.6"
              fill="rgba(16,185,129,0.12)"
            />
            <path
              d="M9.5 11.2L14 8.5L18.5 11.2V16.8L14 19.5L9.5 16.8V11.2Z"
              stroke="#34D399"
              strokeWidth="1.4"
            />
            <path
              d="M14 2.5V8.5M24 19.8L18.5 16.8M4 19.8L9.5 16.8"
              stroke="#6EE7B7"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
            <circle cx="14" cy="14" r="2" fill="#A7F3D0" />
          </svg>
        )}

        {/* 2. Critical Challenger — Violet Orbital Slash */}
        {memberId === 'challenger' && (
          <svg viewBox="0 0 28 28" className={svgDim} fill="none" aria-hidden="true">
            <ellipse
              cx="14"
              cy="14"
              rx="10.5"
              ry="5.5"
              transform="rotate(-32 14 14)"
              stroke="#A855F7"
              strokeWidth="1.6"
              fill="rgba(168,85,247,0.12)"
            />
            <circle cx="14" cy="14" r="5" stroke="#C084FC" strokeWidth="1.4" />
            <path
              d="M5.5 22.5L22.5 5.5"
              stroke="#E9D5FF"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            <circle cx="21.5" cy="6.5" r="1.8" fill="#C084FC" />
          </svg>
        )}

        {/* 3. Fact & Code Verifier — Cyan Diamond Lattice */}
        {memberId === 'verifier' && (
          <svg viewBox="0 0 28 28" className={svgDim} fill="none" aria-hidden="true">
            <polygon
              points="14,2.5 25.5,14 14,25.5 2.5,14"
              stroke="#06B6D4"
              strokeWidth="1.6"
              fill="rgba(6,182,212,0.12)"
            />
            <path
              d="M8.5 14L14 8.5L19.5 14L14 19.5Z"
              stroke="#22D3EE"
              strokeWidth="1.4"
            />
            <path
              d="M14 2.5V25.5M2.5 14H25.5"
              stroke="#67E8F9"
              strokeOpacity="0.65"
              strokeWidth="1.1"
            />
            <circle cx="14" cy="14" r="1.9" fill="#CFFAFE" />
          </svg>
        )}

        {/* 4. Final Judge / Ultron — Crimson-Gold 4-Point Neural Spark */}
        {memberId === 'judge' && (
          <svg viewBox="0 0 28 28" className={svgDim} fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="ultronJudgeGrad" x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#F43F5E" />
                <stop offset="100%" stopColor="#F59E0B" />
              </linearGradient>
            </defs>
            <path
              d="M14 2L17 11L26 14L17 17L14 26L11 17L2 14L11 11L14 2Z"
              fill="url(#ultronJudgeGrad)"
              fillOpacity="0.22"
              stroke="url(#ultronJudgeGrad)"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <circle cx="14" cy="14" r="3" fill="#FDE68A" />
            <circle cx="14" cy="14" r="1.3" fill="#F43F5E" />
          </svg>
        )}

        {/* Fast Mode Mini Core */}
        {memberId === 'fast' && (
          <svg viewBox="0 0 28 28" className={svgDim} fill="none" aria-hidden="true">
            <circle cx="14" cy="14" r="9.5" stroke="var(--accent-primary)" strokeWidth="1.5" />
            <polygon
              points="14,7.5 20.5,14 14,20.5 7.5,14"
              stroke="var(--accent-secondary)"
              strokeWidth="1.4"
              fill="var(--accent-soft)"
            />
            <circle cx="14" cy="14" r="2" fill="var(--accent-primary)" />
          </svg>
        )}
      </div>

      {active && showEqualizer && <EqualizerBars color={meta.barColor} />}
    </div>
  );
};
