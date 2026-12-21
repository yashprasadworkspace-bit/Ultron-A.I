import React from 'react';
import { motion } from 'motion/react';
import { Clock, Film, Image as ImageIcon, Layers, MessageSquare, Ratio } from 'lucide-react';
import {
  IMAGE_ASPECT_RATIOS,
  ImageAspectRatio,
  ImageStylePreset,
  MEDIA_IMAGE_PRESETS,
  VideoAspectRatio,
  VideoMotionPreset,
} from '../types/ultron';
import { TAB_SPRING } from '../lib/motionPresets';

interface MediaStudioBarProps {
  outputType: 'image' | 'video';
  imageStyle: ImageStylePreset;
  onImageStyleChange: (style: ImageStylePreset) => void;
  imageAspectRatio: ImageAspectRatio;
  onImageAspectRatioChange: (ratio: ImageAspectRatio) => void;
  videoMotion: VideoMotionPreset;
  onVideoMotionChange: (motionPreset: VideoMotionPreset) => void;
  videoAspectRatio: VideoAspectRatio;
  onVideoAspectRatioChange: (ratio: VideoAspectRatio) => void;
  autoEnhancePrompt: boolean;
  onToggleAutoEnhancePrompt: (val: boolean) => void;
  onSelectStarterPrompt: (prompt: string, opts?: { style?: ImageStylePreset; motion?: VideoMotionPreset }) => void;
  onBackToChat?: () => void;
}

export const MediaStudioBar: React.FC<MediaStudioBarProps> = ({
  outputType,
  imageStyle,
  onImageStyleChange,
  imageAspectRatio,
  onImageAspectRatioChange,
  onSelectStarterPrompt,
  onBackToChat,
}) => {
  const isVideo = outputType === 'video';
  const isFreeDiagramMode = outputType === 'image' && imageStyle === 'diagram';
  const accentColor = isVideo ? '#F59E0B' : '#10B981';
  const accentSoft = isVideo ? 'rgba(245, 158, 11, 0.12)' : 'rgba(16, 185, 129, 0.12)';
  const accentBorder = isVideo ? 'rgba(245, 158, 11, 0.32)' : 'rgba(16, 185, 129, 0.32)';

  const diagramPresets = MEDIA_IMAGE_PRESETS.filter((p) => p.stylePreset === 'diagram');

  return (
    <div
      className="px-3 sm:px-3.5 py-2.5 border-b space-y-2.5"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Paused Coming Soon Banner for Paid-Key HD Image & Video Generation */}
      {(!isFreeDiagramMode || isVideo) && (
        <div
          className="px-3.5 py-3 rounded-xl border flex flex-wrap items-center justify-between gap-3"
          style={{
            backgroundColor: accentSoft,
            borderColor: accentBorder,
          }}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <div
              className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5"
              style={{
                backgroundColor: 'var(--bg-surface-solid)',
                borderColor: accentBorder,
                color: accentColor,
              }}
            >
              {isVideo ? <Film className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="text-xs font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {isVideo ? 'AI Video Generation' : 'HD Image Generation'}
                </span>
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono font-semibold uppercase tracking-wide"
                  style={{
                    backgroundColor: 'var(--bg-surface-solid)',
                    borderColor: accentBorder,
                    color: accentColor,
                  }}
                >
                  <Clock className="w-2.5 h-2.5" />
                  Coming Soon in Next Version
                </span>
              </div>
              <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {isVideo
                  ? 'Paused for now — AI video generation requires a paid API key and will launch in the next version.'
                  : 'Paused for now — photorealistic HD image generation requires a paid API key and will launch in the next version. Free SVG Diagrams are still available.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {!isVideo && (
              <button
                type="button"
                onClick={() => onImageStyleChange('diagram')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium ultron-press whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface-solid)',
                  borderColor: accentBorder,
                  color: accentColor,
                }}
              >
                <Layers className="w-3.5 h-3.5" />
                Use Free SVG Diagrams
              </button>
            )}
            {onBackToChat && (
              <button
                type="button"
                onClick={onBackToChat}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium ultron-press whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Back to Chat
              </button>
            )}
          </div>
        </div>
      )}

      {/* Free SVG Diagram Controls when user switches into Diagram mode */}
      {isFreeDiagramMode && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium"
                style={{
                  backgroundColor: accentSoft,
                  borderColor: accentBorder,
                  color: accentColor,
                }}
              >
                <Layers className="w-3 h-3" />
                SVG Diagram Studio (Free)
              </span>
              <button
                type="button"
                onClick={() => onImageStyleChange('photorealistic')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10.5px] font-mono cursor-pointer transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                <Clock className="w-3 h-3" />
                HD Photos: Coming Soon
              </button>
            </div>

            <div
              className="inline-flex items-center gap-0.5 p-0.5 rounded-lg border"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
              role="radiogroup"
              aria-label="Diagram aspect ratio"
            >
              <span
                className="px-1.5 text-[10px] inline-flex items-center select-none"
                style={{ color: 'var(--text-muted)' }}
              >
                <Ratio className="w-3 h-3" />
              </span>
              {IMAGE_ASPECT_RATIOS.map((ar) => {
                const active = imageAspectRatio === ar.id;
                return (
                  <button
                    key={ar.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => onImageAspectRatioChange(ar.id)}
                    className="relative px-2 py-1 rounded-md text-[11px] font-mono font-medium transition-colors whitespace-nowrap cursor-pointer"
                    style={{
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {active && (
                      <motion.span
                        layoutId="studio-image-ratio-pill"
                        transition={TAB_SPRING}
                        className="absolute inset-0 rounded-md"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      />
                    )}
                    <span className="relative z-10">{ar.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <span
              className="text-[10.5px] font-medium shrink-0 select-none pr-0.5"
              style={{ color: 'var(--text-muted)' }}
            >
              Templates:
            </span>
            {diagramPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectStarterPrompt(preset.prompt, { style: 'diagram' })}
                className="px-2.5 py-1 rounded-lg border text-[11px] ultron-press whitespace-nowrap shrink-0 cursor-pointer transition-colors hover:border-white/25"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
