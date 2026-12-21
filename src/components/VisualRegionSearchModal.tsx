import React, { useEffect, useRef, useState } from 'react';
import {
  Crop,
  Monitor,
  Send,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';

interface VisualRegionSearchModalProps {
  open: boolean;
  initialImageDataUrl?: string;
  initialImageName?: string;
  onClose: () => void;
  onSubmitRegionSearch: (params: {
    croppedDataUrl: string;
    fileName: string;
    question: string;
  }) => void;
}

interface SelectionBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const QUICK_VISUAL_ACTIONS = [
  {
    label: 'Identify this object or landmark',
    prompt: 'Identify the selected region in detail and explain what it is and its key characteristics.',
  },
  {
    label: 'Read & explain text / formula',
    prompt: 'Transcribe all visible text, code, or mathematical formulas in this selected region and explain what they mean.',
  },
  {
    label: 'Diagnose UI / code error',
    prompt: 'Analyze the error message or UI issue shown in this selected region and provide the root cause and fix.',
  },
  {
    label: 'Compare options / products',
    prompt: 'Identify the item or specification in this selected region and compare it with top alternatives.',
  },
];

export const VisualRegionSearchModal: React.FC<VisualRegionSearchModalProps> = ({
  open,
  initialImageDataUrl,
  initialImageName,
  onClose,
  onSubmitRegionSearch,
}) => {
  const [imageDataUrl, setImageDataUrl] = useState<string>(initialImageDataUrl || '');
  const [imageName, setImageName] = useState<string>(initialImageName || 'visual-selection.png');
  const [selection, setSelection] = useState<SelectionBox | null>(null);
  const [question, setQuestion] = useState<string>(
    'Identify and explain what is shown in this selected region.',
  );
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (open) {
      if (initialImageDataUrl) {
        setImageDataUrl(initialImageDataUrl);
        setImageName(initialImageName || 'selected-region.png');
      }
      setSelection(null);
      setStatusNote(null);
    }
  }, [open, initialImageDataUrl, initialImageName]);

  if (!open) return null;

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setStatusNote('Please choose a valid PNG, JPEG, WebP, or GIF image.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageDataUrl(reader.result);
        setImageName(file.name || 'uploaded-image.png');
        setSelection(null);
        setStatusNote(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleCaptureScreenTab = async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== 'function'
    ) {
      setStatusNote(
        'Screen/tab capture is not supported in this browser context. Please upload or paste a screenshot instead.',
      );
      return;
    }

    try {
      setStatusNote('Select a browser tab or window in the permission prompt…');
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      await video.play();

      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const capturedUrl = canvas.toDataURL('image/png');
        setImageDataUrl(capturedUrl);
        setImageName(`screen-capture-${Date.now()}.png`);
        setSelection(null);
        setStatusNote('Captured frame! Drag across any area on the image to select a region.');
      }
      track?.stop();
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      setStatusNote(
        'Screen capture was cancelled or blocked by browser permissions. You can upload a screenshot directly.',
      );
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    e.currentTarget.setPointerCapture(e.pointerId);
    dragOriginRef.current = { x, y };
    setSelection({ x, y, width: 0, height: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current || !imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    const curX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const curY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const x = Math.min(dragOriginRef.current.x, curX);
    const y = Math.min(dragOriginRef.current.y, curY);
    const width = Math.abs(curX - dragOriginRef.current.x);
    const height = Math.abs(curY - dragOriginRef.current.y);
    setSelection({ x, y, width, height });
  };

  const handlePointerUp = () => {
    dragOriginRef.current = null;
  };

  const buildCroppedDataUrl = (): string => {
    const img = imgRef.current;
    if (!img || !imageDataUrl) return imageDataUrl;
    if (!selection || selection.width < 12 || selection.height < 12) {
      return imageDataUrl;
    }

    const displayRect = img.getBoundingClientRect();
    const scaleX = img.naturalWidth / Math.max(1, displayRect.width);
    const scaleY = img.naturalHeight / Math.max(1, displayRect.height);

    const sx = Math.max(0, Math.round(selection.x * scaleX));
    const sy = Math.max(0, Math.round(selection.y * scaleY));
    const sw = Math.min(img.naturalWidth - sx, Math.max(16, Math.round(selection.width * scaleX)));
    const sh = Math.min(
      img.naturalHeight - sy,
      Math.max(16, Math.round(selection.height * scaleY)),
    );

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return imageDataUrl;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL('image/png');
  };

  const handleDispatchVisualSearch = (customPrompt?: string) => {
    if (!imageDataUrl) return;
    const croppedDataUrl = buildCroppedDataUrl();
    const finalPrompt = (customPrompt || question).trim() || 'Explain this selected visual region.';
    onSubmitRegionSearch({
      croppedDataUrl,
      fileName: selection && selection.width >= 12 ? `region-${imageName}` : imageName,
      question: finalPrompt,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Visual Region Search"
    >
      <div className="w-full max-w-3xl rounded-2xl border border-white/15 bg-[#0c1018] text-slate-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-sky-500/20 border border-sky-400/35 flex items-center justify-center text-sky-300">
              <Crop className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">
                ULTRON Visual Region Search (Select-to-Search)
              </h3>
              <p className="text-[11px] text-slate-400">
                Drag a box over any part of an image or captured screen tab to ask a targeted question
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/10 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Upload Image</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={handleCaptureScreenTab}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 border border-sky-400/30 cursor-pointer"
              title="Capture a browser tab or window with explicit browser permission"
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>Capture Screen / Tab</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] flex items-center justify-center text-slate-300 cursor-pointer"
              aria-label="Close Visual Region Search"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {statusNote && (
            <div className="px-3.5 py-2 rounded-xl bg-sky-500/10 border border-sky-400/25 text-xs text-sky-200">
              {statusNote}
            </div>
          )}

          {/* Interactive Region Selection Canvas */}
          {imageDataUrl ? (
            <div className="flex flex-col items-center">
              <div
                ref={containerRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                className="relative inline-block max-h-[340px] overflow-hidden rounded-xl border border-white/15 bg-black/50 select-none cursor-crosshair"
              >
                <img
                  ref={imgRef}
                  src={imageDataUrl}
                  alt="Visual selection target"
                  draggable={false}
                  className="max-h-[340px] w-auto object-contain block pointer-events-none"
                />

                {selection && selection.width > 4 && selection.height > 4 && (
                  <div
                    style={{
                      left: `${selection.x}px`,
                      top: `${selection.y}px`,
                      width: `${selection.width}px`,
                      height: `${selection.height}px`,
                    }}
                    className="absolute border-2 border-sky-400 bg-sky-400/15 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] pointer-events-none rounded-md"
                  >
                    <span className="absolute -top-6 left-0 px-2 py-0.5 rounded bg-sky-500 text-slate-950 text-[10px] font-bold whitespace-nowrap">
                      Selected Region ({Math.round(selection.width)}×{Math.round(selection.height)})
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between w-full mt-2 text-[11px] text-slate-400">
                <span>
                  {selection && selection.width >= 12
                    ? 'Region highlighted — ULTRON will crop and analyze this exact area.'
                    : 'Tip: Drag across any region on the image to focus ULTRON on that exact area.'}
                </span>
                {selection && (
                  <button
                    type="button"
                    onClick={() => setSelection(null)}
                    className="text-sky-300 hover:underline cursor-pointer"
                  >
                    Reset selection (use full image)
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="py-12 px-4 rounded-2xl border border-dashed border-white/15 bg-white/[0.02] text-center space-y-3">
              <Crop className="w-8 h-8 text-sky-300 mx-auto opacity-80" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-white">
                  Upload an image or capture a screen tab to start Visual Region Search
                </p>
                <p className="text-xs text-slate-400">
                  Highlight any diagram, product, UI error, landmark, or block of text for instant analysis
                </p>
              </div>
            </div>
          )}

          {/* Quick One-Tap Visual Actions */}
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
              One-Tap Region Actions
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {QUICK_VISUAL_ACTIONS.map((act) => (
                <button
                  key={act.label}
                  type="button"
                  disabled={!imageDataUrl}
                  onClick={() => handleDispatchVisualSearch(act.prompt)}
                  className="flex items-center justify-between px-3 py-2 rounded-xl bg-white/[0.03] hover:bg-sky-500/15 border border-white/10 hover:border-sky-400/35 text-xs text-slate-200 text-left transition-colors cursor-pointer disabled:opacity-40"
                >
                  <span className="font-medium">{act.label}</span>
                  <Sparkles className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                </button>
              ))}
            </div>
          </div>

          {/* Custom Question Input */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask anything about the selected region…"
              className="flex-1 px-3.5 py-2 rounded-xl bg-white/[0.04] border border-white/15 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
            />
            <button
              type="button"
              disabled={!imageDataUrl || !question.trim()}
              onClick={() => handleDispatchVisualSearch()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 transition-colors cursor-pointer disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Analyze Region</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
