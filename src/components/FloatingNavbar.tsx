import React, { useMemo } from 'react';
import type { User } from 'firebase/auth';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BookOpen,
  Check,
  Command,
  Link2,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  Sun,
} from 'lucide-react';
import { ChatMessage, ChatThread, DrawerType, type SettingsTab } from '../types/ultron';
import type { AppearanceMode } from '../lib/theme';
import { UltronLogo } from './UltronLogo';
import { ExportThreadMenu } from './ExportThreadMenu';
import {
  EASE_OUT_EXPO,
  TACTILE_TAP,
  TACTILE_TRANSITION,
} from '../lib/motionPresets';
import {
  ULTRON_COMMAND_SECTIONS,
  type UltronCommandSection,
} from '../lib/commandSections';

interface FloatingNavbarProps {
  showWelcome: boolean;
  sidebarOpen: boolean;
  isKeyboardOpen: boolean;
  activeThread: ChatThread | null;
  activeMessages: ChatMessage[];
  appearance: AppearanceMode;
  onToggleAppearance: () => void;
  coreGlowColor: string;
  user: User | null;
  authReady: boolean;
  headerShareCopied: boolean;
  onOpenSidebar: () => void;
  onOpenDrawer: (drawer: Exclude<DrawerType, null>) => void;
  onOpenStudyPack: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onOpenShareGuard: () => void;
  onGoogleSignIn: () => void;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  attachedContextCount?: number;
  spatialFocused?: boolean;
  onToggleSpatialFocus?: () => void;
  activeCommandSection?: UltronCommandSection;
  onSelectCommandSection?: (section: UltronCommandSection) => void;
  onOpenCommandPalette?: () => void;
}

export const FloatingNavbar: React.FC<FloatingNavbarProps> = React.memo(
  ({
    showWelcome,
    sidebarOpen,
    isKeyboardOpen,
    activeThread,
    activeMessages,
    appearance,
    onToggleAppearance,
    coreGlowColor,
    user,
    authReady,
    headerShareCopied,
    onOpenSidebar,
    onOpenDrawer,
    onOpenStudyPack,
    onOpenSettings,
    onOpenShareGuard,
    onGoogleSignIn,
    rightPanelOpen = false,
    onToggleRightPanel,
    attachedContextCount = 0,
    spatialFocused = false,
    onToggleSpatialFocus,
    activeCommandSection = 'workspace',
    onSelectCommandSection,
    onOpenCommandPalette,
  }) => {
    const prefersReducedMotion = Boolean(useReducedMotion());
    const isDark = appearance === 'dark';

    const commandSectionNav = onSelectCommandSection ? (
      <nav
        aria-label="ULTRON Unified Command Centre Sections"
        className="hidden md:flex items-center gap-1 overflow-x-auto max-w-[680px] px-1 py-0.5 rounded-xl border"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {ULTRON_COMMAND_SECTIONS.map((sec) => {
          const active = activeCommandSection === sec.id;
          return (
            <button
              key={sec.id}
              type="button"
              onClick={() => onSelectCommandSection(sec.id)}
              title={sec.description}
              className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              {sec.shortLabel}
            </button>
          );
        })}
      </nav>
    ) : null;

    const userDisplayName = useMemo(() => {
      if (!user) return '';
      const raw = user.displayName?.trim() || user.email?.split('@')[0] || 'Account';
      return raw.split(/\s+/)[0];
    }, [user]);

    const userInitial = useMemo(() => {
      if (!user) return 'U';
      const src = user.displayName?.trim() || user.email || 'U';
      return src.charAt(0).toUpperCase();
    }, [user]);

    // Animated Sun / Moon Appearance Toggle â€” ONLY Light (Sun) & Dark (Moon)
    const appearanceToggle = (
      <motion.button
        type="button"
        onClick={onToggleAppearance}
        whileHover={prefersReducedMotion ? undefined : { y: -0.5, scale: 1.04 }}
        whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
        transition={TACTILE_TRANSITION}
        title={isDark ? 'Switch to Light mode' : 'Switch to Dark mode'}
        aria-label={isDark ? 'Switch to Light mode' : 'Switch to Dark mode'}
        aria-pressed={isDark}
        className="relative w-8.5 h-8.5 rounded-xl flex items-center justify-center transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        style={{ color: 'var(--text-secondary)' }}
      >
        <AnimatePresence mode="wait" initial={false}>
          {isDark ? (
            <motion.span
              key="appearance-moon"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: -48, scale: 0.72 }}
              animate={{ opacity: 1, rotate: 0, scale: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: 48, scale: 0.72 }}
              transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
              className="flex items-center justify-center"
              style={{ color: 'var(--accent-primary)' }}
            >
              <Moon className="w-[17px] h-[17px]" />
            </motion.span>
          ) : (
            <motion.span
              key="appearance-sun"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: 48, scale: 0.72 }}
              animate={{ opacity: 1, rotate: 0, scale: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: -48, scale: 0.72 }}
              transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
              className="flex items-center justify-center"
              style={{ color: 'var(--accent-primary)' }}
            >
              <Sun className="w-[17px] h-[17px]" />
            </motion.span>
          )}
        </AnimatePresence>
      </motion.button>
    );

    const authControl = user ? (
      <motion.button
        type="button"
        onClick={() => onOpenSettings('avatar-voice')}
        whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
        whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
        transition={TACTILE_TRANSITION}
        title={`Signed in as ${user.displayName || user.email || 'Account'} Â· Account & preferences`}
        aria-label="Open account settings"
        className="h-8.5 pl-1 pr-2 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        style={{ color: 'var(--text-primary)' }}
      >
        {user.photoURL ? (
          <img
            src={user.photoURL}
            alt={userDisplayName}
            referrerPolicy="no-referrer"
            className="w-6 h-6 rounded-lg object-cover shrink-0"
          />
        ) : (
          <span
            className="w-6 h-6 rounded-lg flex items-center justify-center text-[11px] font-semibold shrink-0"
            style={{
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent-primary)',
            }}
          >
            {userInitial}
          </span>
        )}
        <span className="hidden xl:inline max-w-[88px] truncate">{userDisplayName}</span>
      </motion.button>
    ) : authReady ? (
      <motion.button
        type="button"
        onClick={onGoogleSignIn}
        whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
        whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
        transition={TACTILE_TRANSITION}
        title="Sign in with Google to sync workspace threads"
        className="h-8.5 px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer touch-manipulation hover:border-[var(--accent-border)]"
        style={{
          backgroundColor: 'var(--bg-surface-solid)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="#4285F4"
            d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.51-1.14 2.79-2.4 3.65v3.01h3.88c2.27-2.09 3.54-5.17 3.54-8.9z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.01c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.11C3.26 21.3 7.31 24 12 24z"
          />
          <path
            fill="#FBBC05"
            d="M5.28 14.28c-.24-.72-.38-1.49-.38-2.28s.14-1.56.38-2.28V6.61H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.39l3.99-3.11z"
          />
          <path
            fill="#EA4335"
            d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.61l3.99 3.11c.95-2.85 3.6-4.97 6.72-4.97z"
          />
        </svg>
        <span>Sign in</span>
      </motion.button>
    ) : null;

    // Ultra-Minimal Homepage Header: Sidebar toggle, Command Studios Nav, Sun/Moon toggle, Settings, Account
    if (showWelcome) {
      return (
        <motion.header
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={
            prefersReducedMotion
              ? { duration: 0.08 }
              : { duration: 0.34, ease: EASE_OUT_EXPO }
          }
          className="relative h-14 px-4 sm:px-6 flex items-center justify-between gap-3 shrink-0 z-30 bg-transparent"
        >
          <div className="flex items-center gap-2">
            {!sidebarOpen && (
              <motion.button
                type="button"
                onClick={onOpenSidebar}
                whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                transition={TACTILE_TRANSITION}
                aria-label="Open chat history and sidebar"
                title="Open sidebar"
                className="w-8.5 h-8.5 rounded-xl flex items-center justify-center transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <PanelLeftOpen className="w-[18px] h-[18px]" />
              </motion.button>
            )}
            {commandSectionNav}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenCommandPalette && (
              <motion.button
                type="button"
                onClick={onOpenCommandPalette}
                whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                transition={TACTILE_TRANSITION}
                title="Open Command Palette (âŒ˜K)"
                aria-label="Open Command Palette"
                className="h-8.5 px-2.5 rounded-xl border inline-flex items-center gap-1.5 text-[11.5px] font-medium transition-colors cursor-pointer touch-manipulation hover:border-[var(--accent-border)]"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <Command className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span className="hidden sm:inline">Command</span>
                <kbd className="font-mono text-[10px] opacity-75">âŒ˜K</kbd>
              </motion.button>
            )}
            {appearanceToggle}
            <motion.button
              type="button"
              onClick={() => onOpenSettings('themes')}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              title="Settings (âŒ˜,)"
              aria-label="Open settings"
              className="group w-8.5 h-8.5 rounded-xl inline-flex items-center justify-center transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Settings className="w-[17px] h-[17px] transition-transform duration-300 group-hover:rotate-45" />
            </motion.button>
            {authControl}
          </div>
        </motion.header>
      );
    }

    // Active Chat Workspace Header
    return (
      <motion.header
        initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={
          prefersReducedMotion
            ? { duration: 0.1 }
            : { duration: 0.22, ease: EASE_OUT_EXPO }
        }
        className={`relative ${isKeyboardOpen ? 'h-11' : 'h-13'} px-3.5 sm:px-5 flex items-center justify-between gap-3 shrink-0 z-30 border-b ultron-glass transition-[height] duration-200`}
        style={{
          borderColor: 'var(--border-subtle)',
          willChange: 'transform, opacity',
        }}
      >
        {/* Left Zone: Sidebar Reveal + Clean Breadcrumb Thread Title */}
        <div className="flex items-center gap-2 min-w-0">
          {!sidebarOpen && (
            <motion.button
              type="button"
              onClick={onOpenSidebar}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              aria-label="Open navigation sidebar"
              title="Open sidebar"
              className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08] shrink-0"
              style={{ color: 'var(--text-secondary)' }}
            >
              <PanelLeftOpen className="w-4 h-4" />
            </motion.button>
          )}

          {!sidebarOpen && (
            <div className="shrink-0 mr-0.5">
              <UltronLogo size="sm" glowColor={coreGlowColor} />
            </div>
          )}

          <AnimatePresence mode="wait" initial={false}>
            {activeThread ? (
              <motion.div
                key={activeThread.id}
                initial={{ opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                className="flex items-center gap-2 min-w-0"
              >
                <span
                  className="font-display text-[13.5px] font-semibold tracking-[-0.015em] truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {activeThread.title}
                </span>
              </motion.div>
            ) : (
              <motion.div
                key="ultron-active-session"
                initial={{ opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                className="flex items-center gap-2 min-w-0"
              >
                <span
                  className="font-display text-[13.5px] font-semibold tracking-[0.04em] truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  ULTRON A.I.
                </span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {commandSectionNav}

        {/* Right Zone: Icon-Led Minimalist Utilities + Sun/Moon Toggle + File Explorer + Account */}
        <div className="flex items-center gap-1 shrink-0">
          {activeThread && activeMessages.length > 0 && (
            <>
              <ExportThreadMenu
                thread={activeThread}
                messages={activeMessages}
                onOpenDrive={() => onOpenDrawer('drive')}
              />
              <motion.button
                type="button"
                onClick={onOpenShareGuard}
                whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
                whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
                transition={TACTILE_TRANSITION}
                title="Share conversation"
                aria-label="Share conversation"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                style={{ color: 'var(--text-secondary)' }}
              >
                {headerShareCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    <span className="hidden sm:inline">Copied</span>
                  </>
                ) : (
                  <>
                    <Link2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Share</span>
                  </>
                )}
              </motion.button>
            </>
          )}

          <motion.button
            type="button"
            onClick={onOpenStudyPack}
            whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
            whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
            transition={TACTILE_TRANSITION}
            title="Study Pack & PDF Studio"
            aria-label="Open Study Pack Studio"
            className="hidden sm:inline-flex items-center justify-center w-8 h-8 rounded-lg transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <BookOpen className="w-4 h-4" />
          </motion.button>

          {onToggleSpatialFocus && (
            <motion.button
              type="button"
              onClick={onToggleSpatialFocus}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              title={
                spatialFocused
                  ? 'Exit Focus Zoom (Esc)'
                  : 'Spatial Focus Zoom (double-click canvas)'
              }
              aria-label={spatialFocused ? 'Exit spatial focus view' : 'Enter spatial focus view'}
              aria-pressed={spatialFocused}
              className="hidden sm:inline-flex items-center justify-center w-8 h-8 rounded-lg transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
              style={{
                backgroundColor: spatialFocused ? 'var(--accent-soft)' : 'transparent',
                color: spatialFocused ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              {spatialFocused ? (
                <Minimize2 className="w-4 h-4 shrink-0" />
              ) : (
                <Maximize2 className="w-4 h-4 shrink-0" />
              )}
            </motion.button>
          )}

          {onOpenCommandPalette && (
            <motion.button
              type="button"
              onClick={onOpenCommandPalette}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              title="Open Command Palette (âŒ˜K)"
              aria-label="Open Command Palette"
              className="h-8 px-2 rounded-lg border inline-flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer touch-manipulation hover:border-[var(--accent-border)]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <Command className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
              <kbd className="hidden sm:inline font-mono text-[10px]">âŒ˜K</kbd>
            </motion.button>
          )}

          <motion.button
            type="button"
            onClick={() => onOpenSettings('themes')}
            whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
            whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
            transition={TACTILE_TRANSITION}
            title="Settings & Preferences (âŒ˜,)"
            aria-label="Open settings"
            className="group inline-flex items-center justify-center w-8 h-8 rounded-lg transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Settings className="w-4 h-4 transition-transform duration-300 group-hover:rotate-45" />
          </motion.button>

          <span
            aria-hidden="true"
            className="hidden sm:block w-px h-4 mx-1"
            style={{ backgroundColor: 'var(--border-subtle)' }}
          />

          {appearanceToggle}

          {false && onToggleRightPanel && (
            <motion.button
              type="button"
              onClick={onToggleRightPanel}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : TACTILE_TAP}
              transition={TACTILE_TRANSITION}
              title={rightPanelOpen ? 'Hide file explorer' : 'Show file explorer'}
              aria-label={rightPanelOpen ? 'Hide file explorer' : 'Show file explorer'}
              aria-pressed={rightPanelOpen}
              className="relative h-8 px-2 rounded-lg inline-flex items-center justify-center gap-1 text-xs font-medium transition-colors cursor-pointer touch-manipulation hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
              style={{
                backgroundColor: rightPanelOpen ? 'var(--accent-soft)' : 'transparent',
                color: rightPanelOpen ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              {rightPanelOpen ? (
                <PanelRightClose className="w-4 h-4 shrink-0" />
              ) : (
                <PanelRightOpen className="w-4 h-4 shrink-0" />
              )}
              {attachedContextCount > 0 && (
                <span
                  className="font-mono text-[10.5px] font-semibold tabular-nums"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  {attachedContextCount}
                </span>
              )}
            </motion.button>
          )}

          {authControl}
        </div>
      </motion.header>
    );
  },
);
FloatingNavbar.displayName = 'FloatingNavbar';

