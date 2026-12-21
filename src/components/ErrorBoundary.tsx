import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  errorMessage: string;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeName?: string;
  compact?: boolean;
  onReset?: () => void;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, State> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`Ultron AI boundary (${this.props.scopeName || 'root'}) caught error:`, error, info);
  }

  render() {
    if (this.state.hasError) {
      let friendlyText = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage) as { error?: string; operationType?: string };
        if (parsed.error) {
          friendlyText = `Cloud sync issue (${parsed.operationType || 'operation'}): ${parsed.error}`;
        }
      } catch {
        // Keep plain message
      }

      if (this.props.compact) {
        return (
          <div
            role="alert"
            className="w-full rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 space-y-2.5 text-xs text-[#E6E9EF]"
          >
            <div className="flex items-center gap-2 text-amber-300 font-semibold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{this.props.scopeName ? `${this.props.scopeName} encountered an issue` : 'Panel Recovery'}</span>
            </div>
            <p className="text-[#B8C0D0] leading-relaxed break-words">{friendlyText}</p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                this.props.onReset?.();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E6E9EF] text-[#0B0D10] text-xs font-medium hover:bg-white transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Retry Panel
            </button>
          </div>
        );
      }

      return (
        <div className="min-h-screen bg-[#0B0D10] text-[#E6E9EF] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#12151B] border border-[#222733] rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-amber-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="font-display text-lg font-semibold text-[#F4F6FA]">
                Workspace Recovery
              </h2>
            </div>
            <p className="text-sm text-[#9AA3B5] leading-relaxed break-words">
              {friendlyText}
            </p>
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E6E9EF] text-[#0B0D10] text-sm font-medium hover:bg-white transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                Reload Workspace
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    window.localStorage.removeItem('ultron_guest_workspace_v1');
                    window.localStorage.removeItem('ultron_guest_shares_v1');
                  } catch {
                    // Ignore storage restrictions
                  }
                  window.location.reload();
                }}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#2D3545] text-[#C8D0DF] text-sm font-medium hover:bg-white/5 transition-colors cursor-pointer"
              >
                Reset Local Cache
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
