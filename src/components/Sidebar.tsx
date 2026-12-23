import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react';
import {
  Archive,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  GraduationCap,
  HardDrive,
  History,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  MessageSquareText,
  PanelLeftClose,
  Pencil,
  Pin,
  Plug,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Tag,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { UltronLogo } from './UltronLogo';
import {
  ChatMessage,
  ChatThread,
  DrawerType,
  getThreadLabelConfig,
  PRESET_AVATARS,
  THREAD_LABELS,
  ThreadLabelId,
  UserSettings,
} from '../types/ultron';
import {
  EASE_OUT_EXPO,
  STAGGER_ITEM_VARIANTS,
  STAGGER_LIST_VARIANTS,
  TAB_SPRING,
} from '../lib/motionPresets';
import { filterVisibleMemories } from '../lib/evolutionLoop';
import {
  escapeRegExp,
  extractContentSnippet,
  formatSearchMatchTime,
  getMessageSearchableText,
  SearchScope,
  SearchSenderFilter,
  tokenizeSearchQuery,
} from '../lib/threadSearch';
import {
  ULTRON_COMMAND_SECTIONS,
  type UltronCommandSection,
} from '../lib/commandSections';

interface SidebarProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  threads: ChatThread[];
  messagesByThread?: Record<string, ChatMessage[]>;
  onEnsureSearchIndex?: () => void;
  isIndexingSearch?: boolean;
  indexingProgress?: { indexed: number; total: number } | null;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  searchSenderFilter?: SearchSenderFilter;
  onSearchSenderFilterChange?: (sender: SearchSenderFilter) => void;
  focusSearchSeq?: number;
  activeThreadId: string | null;
  onNewChat: () => void;
  onSelectThread: (id: string) => void;
  onSelectMessageMatch?: (threadId: string, messageId: string) => void;
  onDeleteThread: (id: string) => void;
  onRenameThread?: (id: string, title: string) => void;
  onTogglePinThread?: (id: string) => void;
  onToggleArchiveThread?: (id: string) => void;
  onUpdateThreadLabel?: (id: string, label: ThreadLabelId | '') => void;
  onOpenDrawer: (drawer: Exclude<DrawerType, null>) => void;
  onOpenSettings: () => void;
  onOpenStudyPack?: () => void;
  onOpenMemoryInspector?: () => void;
  activeRoleName: string;
  enabledSkillsCount: number;
  attachmentsCount: number;
  driveConnected?: boolean;
  user: User | null;
  settings: UserSettings;
  logoLayoutId?: string;
  introHidden?: boolean;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  onSignInGoogle: () => void;
  onSignOut: () => void;
  activeCommandSection?: UltronCommandSection;
  onSelectCommandSection?: (section: UltronCommandSection) => void;
}

function groupThreadsByDate(threads: ChatThread[]) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  const pinned: ChatThread[] = [];
  const today: ChatThread[] = [];
  const yesterday: ChatThread[] = [];
  const earlier: ChatThread[] = [];

  for (const t of threads) {
    if (t.pinned) {
      pinned.push(t);
    } else if (t.updatedAt >= startOfToday) {
      today.push(t);
    } else if (t.updatedAt >= startOfYesterday) {
      yesterday.push(t);
    } else {
      earlier.push(t);
    }
  }
  return [
    { label: 'Pinned', items: pinned },
    { label: 'Today', items: today },
    { label: 'Yesterday', items: yesterday },
    { label: 'Earlier', items: earlier },
  ].filter((g) => g.items.length > 0);
}

function renderHighlightedText(text: string, query: string): React.ReactNode {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return text;

  const sortedTokens = [...tokens].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(${sortedTokens.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);

  return parts.map((part, idx) => {
    const isMatch = tokens.some((tok) => tok === part.toLowerCase());
    if (!isMatch) return <React.Fragment key={idx}>{part}</React.Fragment>;
    return (
      <mark
        key={idx}
        className="rounded px-0.5 font-medium"
        style={{
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent-primary)',
        }}
      >
        {part}
      </mark>
    );
  });
}

interface MessageMatchHit {
  messageId: string;
  threadId: string;
  threadTitle: string;
  snippet: string;
  senderLabel: 'You' | 'AI';
  sender: 'user' | 'assistant';
  createdAt: number;
  matchesAllTokens: boolean;
}

interface ContentMatchMeta {
  topHit: MessageMatchHit;
  hits: MessageMatchHit[];
  matchingMessageCount: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  isOpen,
  onToggleOpen,
  threads,
  messagesByThread = {},
  onEnsureSearchIndex,
  isIndexingSearch = false,
  indexingProgress = null,
  searchQuery: controlledSearchQuery,
  onSearchQueryChange,
  searchSenderFilter: controlledSenderFilter,
  onSearchSenderFilterChange,
  focusSearchSeq = 0,
  activeThreadId,
  onNewChat,
  onSelectThread,
  onSelectMessageMatch,
  onDeleteThread,
  onRenameThread,
  onTogglePinThread,
  onToggleArchiveThread,
  onUpdateThreadLabel,
  onOpenDrawer,
  onOpenSettings,
  onOpenStudyPack,
  onOpenMemoryInspector,
  activeRoleName,
  enabledSkillsCount,
  attachmentsCount,
  driveConnected = false,
  user,
  settings,
  logoLayoutId,
  introHidden = false,
  rightPanelOpen = false,
  onToggleRightPanel,
  onSignInGoogle,
  onSignOut,
  activeCommandSection = 'workspace',
  onSelectCommandSection,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [activeRailItem, setActiveRailItem] = useState<
    'chat' | 'workspace' | 'tools' | 'history' | 'settings'
  >('chat');
  const [localSearchQuery, setLocalSearchQuery] = useState('');
  const [localSenderFilter, setLocalSenderFilter] = useState<SearchSenderFilter>('all');
  const [searchScope, setSearchScope] = useState<SearchScope>('all');
  const [resultView, setResultView] = useState<'threads' | 'messages'>('threads');
  const [expandedHitThreads, setExpandedHitThreads] = useState<Record<string, boolean>>({});
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const [activeLabelFilter, setActiveLabelFilter] = useState<ThreadLabelId | 'all'>('all');
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitleDraft, setEditingTitleDraft] = useState<string>('');
  const [labelMenuThreadId, setLabelMenuThreadId] = useState<string | null>(null);
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const labelMenuRef = useRef<HTMLDivElement | null>(null);
  const threadItemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const messageItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const searchQuery =
    controlledSearchQuery !== undefined ? controlledSearchQuery : localSearchQuery;
  const setSearchQuery = (next: string) => {
    if (onSearchQueryChange) {
      onSearchQueryChange(next);
    } else {
      setLocalSearchQuery(next);
    }
  };

  const senderFilter =
    controlledSenderFilter !== undefined ? controlledSenderFilter : localSenderFilter;
  const setSenderFilter = (next: SearchSenderFilter) => {
    if (onSearchSenderFilterChange) {
      onSearchSenderFilterChange(next);
    } else {
      setLocalSenderFilter(next);
    }
  };

  // Reset back to Threads list view when search query is cleared
  useEffect(() => {
    if (!searchQuery.trim()) {
      setResultView((prev) => (prev === 'threads' ? prev : 'threads'));
      setExpandedHitThreads((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [searchQuery]);

  // Close open thread label picker on outside click or Escape
  useEffect(() => {
    if (!labelMenuThreadId) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (labelMenuRef.current && !labelMenuRef.current.contains(e.target as Node)) {
        setLabelMenuThreadId(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLabelMenuThreadId(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [labelMenuThreadId]);

  // Press '/' outside text inputs while sidebar is open to quickly focus thread search
  useEffect(() => {
    if (!isOpen) return;
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [isOpen]);

  // Focus sidebar thread search when triggered via Cmd/Ctrl+K
  useEffect(() => {
    if (focusSearchSeq <= 0 || !isOpen) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      onEnsureSearchIndex?.();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusSearchSeq, isOpen, onEnsureSearchIndex]);

  const labelCounts = useMemo(() => {
    const counts: Partial<Record<ThreadLabelId, number>> = {};
    for (const thread of threads) {
      if (thread.label) {
        counts[thread.label] = (counts[thread.label] || 0) + 1;
      }
    }
    return counts;
  }, [threads]);

  // Precompute searchable corpora per thread (split by sender for fast content filtering)
  const threadSearchIndex = useMemo(() => {
    const map = new Map<
      string,
      {
        titleLower: string;
        metaLower: string;
        contentAllLower: string;
        contentUserLower: string;
        contentAssistantLower: string;
        messages: ChatMessage[];
      }
    >();

    for (const thread of threads) {
      const msgs = messagesByThread[thread.id] || [];
      const titleLower = thread.title.toLowerCase();
      const labelCfg = getThreadLabelConfig(thread.label);
      const metaLower = [
        titleLower,
        thread.mode.toLowerCase(),
        thread.outputType.toLowerCase(),
        ...(labelCfg ? [labelCfg.id, labelCfg.name.toLowerCase()] : []),
      ]
        .filter(Boolean)
        .join('\n');

      const allParts: string[] = [];
      const userParts: string[] = [];
      const assistantParts: string[] = [];

      for (const msg of msgs) {
        const msgText = getMessageSearchableText(msg).toLowerCase();
        if (!msgText) continue;
        allParts.push(msgText);
        if (msg.sender === 'user') {
          userParts.push(msgText);
        } else {
          assistantParts.push(msgText);
        }
      }

      map.set(thread.id, {
        titleLower,
        metaLower,
        contentAllLower: allParts.join('\n'),
        contentUserLower: userParts.join('\n'),
        contentAssistantLower: assistantParts.join('\n'),
        messages: msgs,
      });
    }

    return map;
  }, [threads, messagesByThread]);

  const archivedCount = useMemo(
    () => threads.filter((t) => Boolean(t.archived)).length,
    [threads],
  );

  const { filteredThreads, contentMatchesByThread, flatMessageHits, totalMessageMatches } =
    useMemo(() => {
      const archiveScopedThreads = threads.filter((t) =>
        showArchived ? Boolean(t.archived) : !t.archived,
      );
      const labelScopedThreads =
        activeLabelFilter === 'all'
          ? archiveScopedThreads
          : archiveScopedThreads.filter((t) => t.label === activeLabelFilter);

      const tokens = tokenizeSearchQuery(searchQuery);

      if (tokens.length === 0) {
        return {
          filteredThreads: labelScopedThreads,
          contentMatchesByThread: new Map<string, ContentMatchMeta>(),
          flatMessageHits: [] as MessageMatchHit[],
          totalMessageMatches: 0,
        };
      }

      const matched: ChatThread[] = [];
      const matchMap = new Map<string, ContentMatchMeta>();
      const allHits: MessageMatchHit[] = [];

      for (const thread of labelScopedThreads) {
        const entry = threadSearchIndex.get(thread.id);
        if (!entry) continue;

        const scopedContentCorpus =
          senderFilter === 'user'
            ? entry.contentUserLower
            : senderFilter === 'assistant'
              ? entry.contentAssistantLower
              : entry.contentAllLower;

        const effectiveScope: SearchScope = senderFilter !== 'all' ? 'content' : searchScope;

        const targetCorpus =
          effectiveScope === 'title'
            ? entry.titleLower
            : effectiveScope === 'content'
              ? scopedContentCorpus
              : `${entry.metaLower}\n${scopedContentCorpus}`;

        const matchesCorpus = tokens.every((tok) => targetCorpus.includes(tok));
        if (!matchesCorpus) continue;

        matched.push(thread);

        if (effectiveScope === 'title') continue;

        const threadHits: MessageMatchHit[] = [];
        for (const msg of entry.messages) {
          if (senderFilter !== 'all' && msg.sender !== senderFilter) continue;
          const combinedMsgText = getMessageSearchableText(msg);
          if (!combinedMsgText) continue;
          const combinedLower = combinedMsgText.toLowerCase();

          const hasAnyToken = tokens.some((tok) => combinedLower.includes(tok));
          if (!hasAnyToken) continue;

          const matchesAllTokens = tokens.every((tok) => combinedLower.includes(tok));
          const preferredText =
            msg.content && tokens.some((tok) => msg.content.toLowerCase().includes(tok))
              ? msg.content
              : combinedMsgText;
          const snippet = extractContentSnippet(preferredText, tokens, 92);
          if (!snippet) continue;

          threadHits.push({
            messageId: msg.id,
            threadId: thread.id,
            threadTitle: thread.title,
            snippet,
            senderLabel: msg.sender === 'user' ? 'You' : 'AI',
            sender: msg.sender,
            createdAt: msg.createdAt || thread.updatedAt,
            matchesAllTokens,
          });
        }

        if (threadHits.length > 0) {
          // Prioritize exact all-token matches, then most recent messages
          threadHits.sort((a, b) => {
            if (a.matchesAllTokens !== b.matchesAllTokens) {
              return a.matchesAllTokens ? -1 : 1;
            }
            return b.createdAt - a.createdAt;
          });

          matchMap.set(thread.id, {
            topHit: threadHits[0],
            hits: threadHits,
            matchingMessageCount: threadHits.length,
          });
          allHits.push(...threadHits);
        }
      }

      allHits.sort((a, b) => {
        if (a.matchesAllTokens !== b.matchesAllTokens) {
          return a.matchesAllTokens ? -1 : 1;
        }
        return b.createdAt - a.createdAt;
      });

      return {
        filteredThreads: matched,
        contentMatchesByThread: matchMap,
        flatMessageHits: allHits,
        totalMessageMatches: allHits.length,
      };
    }, [threads, threadSearchIndex, searchQuery, searchScope, senderFilter, activeLabelFilter, showArchived]);

  const flatVisibleThreads = useMemo(
    () => groupThreadsByDate(filteredThreads).flatMap((g) => g.items),
    [filteredThreads],
  );

  const isMessagesView = Boolean(searchQuery.trim()) && resultView === 'messages';
  const navigableCount = isMessagesView ? flatMessageHits.length : flatVisibleThreads.length;

  // Reset keyboard selection when query or filters change
  useEffect(() => {
    setHighlightedIndex(searchQuery.trim() && navigableCount > 0 ? 0 : -1);
  }, [searchQuery, searchScope, senderFilter, activeLabelFilter, resultView, navigableCount]);

  // Keep keyboard-highlighted thread or message scrolled into view during long-history search
  useEffect(() => {
    if (highlightedIndex < 0 || highlightedIndex >= navigableCount) return;
    if (isMessagesView) {
      const hit = flatMessageHits[highlightedIndex];
      if (hit) {
        messageItemRefs.current[hit.messageId]?.scrollIntoView({ block: 'nearest' });
      }
    } else {
      const targetId = flatVisibleThreads[highlightedIndex]?.id;
      if (targetId) {
        threadItemRefs.current[targetId]?.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [highlightedIndex, navigableCount, isMessagesView, flatMessageHits, flatVisibleThreads]);

  const filteredGroups = useMemo(
    () => groupThreadsByDate(filteredThreads),
    [filteredThreads],
  );

  const handleJumpToHit = (threadId: string, messageId: string) => {
    if (onSelectMessageMatch) {
      onSelectMessageMatch(threadId, messageId);
    } else {
      onSelectThread(threadId);
    }
  };

  const presetAvatar = useMemo(
    () => PRESET_AVATARS.find((a) => a.id === settings.avatarId) || PRESET_AVATARS[0],
    [settings.avatarId],
  );

  return (
    <>
      {/* Mobile backdrop */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onToggleOpen}
            className="fixed inset-0 bg-black/55 backdrop-blur-[1px] z-30 lg:hidden"
          />
        )}
      </AnimatePresence>

      <aside
        aria-hidden={!isOpen}
        className={`fixed lg:static inset-y-0 left-0 z-40 flex flex-col overflow-hidden transition-[width,transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] shrink-0 ${
          isOpen
            ? 'w-[252px] max-w-[82vw] translate-x-0 border-r shadow-2xl lg:shadow-none pointer-events-auto visible opacity-100'
            : 'w-[252px] max-w-[82vw] -translate-x-full border-r-0 pointer-events-none invisible opacity-0 lg:w-0 lg:translate-x-0'
        }`}
        style={{
          backgroundColor: 'var(--bg-sidebar)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <motion.div
          initial={{ opacity: 0, x: -10 }}
          animate={introHidden ? { opacity: 0, x: -10 } : { opacity: 1, x: 0 }}
          transition={{ duration: 0.26, delay: introHidden ? 0 : 0.04, ease: [0.22, 1, 0.36, 1] }}
          className="w-[252px] max-w-[82vw] h-full flex flex-col"
        >
          {/* Brand & Collapse */}
          <div className="h-13 px-4 flex items-center justify-between shrink-0">
            <button
              type="button"
              onClick={onNewChat}
              className="flex items-center gap-2.5 text-left group cursor-pointer"
            >
              <div className="shrink-0">
                <UltronLogo size="sm" glowColor={settings.coreGlowColor} />
              </div>
              <span
                className="font-display text-[14px] font-semibold tracking-[0.06em] whitespace-nowrap"
                style={{ color: 'var(--text-primary)' }}
              >
                ULTRON A.I.
              </span>
            </button>
            <motion.button
              type="button"
              onClick={onToggleOpen}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <PanelLeftClose className="w-4 h-4" />
            </motion.button>
          </div>

          {/* + New Chat, Staggered Primary Rail Navigation & Search */}
          <div className="px-3 pb-3 space-y-2.5">
            <motion.button
              type="button"
              onClick={() => {
                setActiveRailItem('chat');
                onNewChat();
              }}
              whileHover={prefersReducedMotion ? undefined : { y: -0.5, scale: 1.01 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.975 }}
              transition={{ duration: 0.14 }}
              className="w-full h-9.5 flex items-center justify-center gap-2 px-3.5 rounded-xl text-[13px] font-semibold transition-opacity hover:opacity-92 whitespace-nowrap cursor-pointer shadow-xs"
              style={{
                backgroundColor: 'var(--cta-bg)',
                color: 'var(--cta-text)',
              }}
            >
              <Plus className="w-3.5 h-3.5" />
              New Chat
            </motion.button>

            {/* Animated Primary Left Rail Nav (Chat, Workspace, Tools, History, Settings) */}
            <LayoutGroup id="left-rail-primary-nav" inherit={false}>
              <motion.nav
                aria-label="Workspace rail"
                variants={STAGGER_LIST_VARIANTS}
                initial={prefersReducedMotion ? false : 'hidden'}
                animate={isOpen && !introHidden ? 'visible' : 'hidden'}
                className="space-y-0.5 pt-0.5"
              >
                {(
                  [
                    {
                      id: 'chat' as const,
                      label: 'Chat',
                      icon: <MessageSquare className="w-3.5 h-3.5 shrink-0" />,
                      onClick: () => {
                        setActiveRailItem('chat');
                        onNewChat();
                      },
                    },
                    false && {
                      id: 'workspace' as const,
                      label: 'Workspace',
                      icon: <FolderKanban className="w-3.5 h-3.5 shrink-0" />,
                      badge: rightPanelOpen ? 'Open' : undefined,
                      onClick: () => {
                        setActiveRailItem('workspace');
                        onToggleRightPanel?.();
                      },
                    },
                    {
                      id: 'tools' as const,
                      label: 'Tools',
                      icon: <Wrench className="w-3.5 h-3.5 shrink-0" />,
                      badge: enabledSkillsCount > 0 ? String(enabledSkillsCount) : undefined,
                      onClick: () => {
                        setActiveRailItem('tools');
                        onOpenDrawer('roles');
                      },
                    },
                    {
                      id: 'history' as const,
                      label: 'History',
                      icon: <History className="w-3.5 h-3.5 shrink-0" />,
                      badge: threads.length > 0 ? String(threads.length) : undefined,
                      onClick: () => {
                        setActiveRailItem('history');
                        onEnsureSearchIndex?.();
                        searchInputRef.current?.focus();
                      },
                    },
                    {
                      id: 'settings' as const,
                      label: 'Settings',
                      icon: <Settings className="w-3.5 h-3.5 shrink-0" />,
                      onClick: () => {
                        setActiveRailItem('settings');
                        onOpenSettings();
                      },
                    },
                  ]
                ).map((item) => {
                  const isActive =
                    activeRailItem === item.id ||
                    (item.id === 'workspace' && rightPanelOpen && activeRailItem === 'workspace');
                  return (
                    <motion.button
                      key={item.id}
                      type="button"
                      variants={prefersReducedMotion ? undefined : STAGGER_ITEM_VARIANTS}
                      whileHover={prefersReducedMotion ? undefined : { x: 3 }}
                      whileTap={prefersReducedMotion ? undefined : { scale: 0.985 }}
                      transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
                      onClick={item.onClick}
                      className="relative w-full min-h-[34px] flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-[13px] font-medium cursor-pointer touch-manipulation select-none transition-colors"
                      style={{
                        color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                        willChange: 'transform',
                      }}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="railActivePill"
                          transition={prefersReducedMotion ? { duration: 0.08 } : TAB_SPRING}
                          className="absolute inset-0 rounded-xl border"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-strong)',
                          }}
                        />
                      )}
                      <span className="relative z-10 inline-flex items-center gap-2.5 min-w-0">
                        <span
                          style={{
                            color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)',
                          }}
                          aria-hidden="true"
                        >
                          {item.icon}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge && (
                        <span
                          className="relative z-10 text-[10.5px] font-mono tabular-nums"
                          style={{
                            color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)',
                          }}
                        >
                          {item.badge}
                        </span>
                      )}
                    </motion.button>
                  );
                })}
              </motion.nav>
            </LayoutGroup>

            {onSelectCommandSection && (
              <div
                className="hidden pt-1 pb-1.5 border-t space-y-1"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div
                  className="px-2 text-[10px] font-mono uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Command Studios
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {ULTRON_COMMAND_SECTIONS.map((sec) => {
                    const isSecActive = activeCommandSection === sec.id;
                    return (
                      <button
                        key={sec.id}
                        type="button"
                        onClick={() => onSelectCommandSection(sec.id)}
                        className="px-2 py-1 rounded-lg border text-left text-[11px] font-medium truncate transition-colors cursor-pointer"
                        style={{
                          backgroundColor: isSecActive ? 'var(--accent-soft)' : 'var(--bg-input)',
                          borderColor: isSecActive ? 'var(--accent-border)' : 'var(--border-subtle)',
                          color: isSecActive ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {sec.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none transition-colors"
                  style={{
                    color:
                      isSearchFocused || searchQuery
                        ? 'var(--accent-primary)'
                        : 'var(--text-muted)',
                  }}
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSearchQuery(next);
                    if (next.trim().length > 0) {
                      onEnsureSearchIndex?.();
                    }
                  }}
                  onFocus={() => {
                    setIsSearchFocused(true);
                    onEnsureSearchIndex?.();
                  }}
                  onBlur={() => setIsSearchFocused(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      if (searchQuery) {
                        setSearchQuery('');
                      } else {
                        searchInputRef.current?.blur();
                      }
                    } else if (e.key === 'ArrowDown' && navigableCount > 0) {
                      e.preventDefault();
                      setHighlightedIndex((prev) =>
                        prev < navigableCount - 1 ? prev + 1 : 0,
                      );
                    } else if (e.key === 'ArrowUp' && navigableCount > 0) {
                      e.preventDefault();
                      setHighlightedIndex((prev) =>
                        prev > 0 ? prev - 1 : navigableCount - 1,
                      );
                    } else if (e.key === 'Enter' && navigableCount > 0) {
                      e.preventDefault();
                      const idx =
                        highlightedIndex >= 0 && highlightedIndex < navigableCount
                          ? highlightedIndex
                          : 0;
                      if (isMessagesView) {
                        const hit = flatMessageHits[idx];
                        if (hit) handleJumpToHit(hit.threadId, hit.messageId);
                      } else {
                        const target =
                          highlightedIndex >= 0 || searchQuery.trim()
                            ? flatVisibleThreads[idx]
                            : null;
                        if (target) {
                          const contentMatch = contentMatchesByThread.get(target.id);
                          if (contentMatch && searchQuery.trim()) {
                            handleJumpToHit(target.id, contentMatch.topHit.messageId);
                          } else {
                            onSelectThread(target.id);
                          }
                        }
                      }
                    }
                  }}
                  placeholder={
                    searchScope === 'title'
                      ? 'Filter thread titles...'
                      : searchScope === 'content'
                        ? 'Search message content...'
                        : 'Search chats...'
                  }
                  aria-label="Full-text search across historical chat threads and message content"
                  className="w-full pl-8 pr-8 py-2 rounded-lg border text-xs transition-[border-color,box-shadow,background-color] duration-150 focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/50 [&::-webkit-search-cancel-button]:hidden"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: isSearchFocused
                      ? 'var(--accent-primary)'
                      : 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                    outline: 'none',
                  }}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Clear thread search"
                    title="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md transition-colors hover:bg-white/10 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                ) : (
                  !isSearchFocused && (
                    <kbd
                      aria-hidden="true"
                      className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded border text-[10px] font-mono leading-none"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-muted)',
                        backgroundColor: 'var(--bg-elevated)',
                      }}
                    >
                      /
                    </kbd>
                  )
                )}
              </div>

              {/* Search Scope (All / Titles / Content) + Sender Filter (All / You / AI) */}
              {(isSearchFocused ||
                searchQuery.trim().length > 0 ||
                searchScope !== 'all' ||
                senderFilter !== 'all') && (
                <div className="space-y-1.5 px-0.5">
                  <div
                    className="flex items-center justify-between gap-1"
                    role="radiogroup"
                    aria-label="Thread search scope"
                  >
                    <div className="inline-flex items-center gap-1">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'title', label: 'Titles' },
                          { id: 'content', label: 'Content' },
                        ] as const
                      ).map((opt) => {
                        const active = searchScope === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setSearchScope(opt.id);
                              if (opt.id === 'title') {
                                setSenderFilter('all');
                                setResultView('threads');
                              } else {
                                onEnsureSearchIndex?.();
                              }
                            }}
                            className="px-2 py-0.5 rounded-md border text-[10px] font-medium transition-colors cursor-pointer"
                            style={{
                              backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                              borderColor: active ? 'var(--accent-border)' : 'var(--border-subtle)',
                              color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    {searchScope !== 'title' && (
                      <div
                        className="inline-flex items-center gap-0.5 rounded-md border p-0.5"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-input)',
                        }}
                        role="radiogroup"
                        aria-label="Filter matching messages by sender"
                      >
                        {(
                          [
                            { id: 'all', label: 'All' },
                            { id: 'user', label: 'You' },
                            { id: 'assistant', label: 'AI' },
                          ] as const
                        ).map((opt) => {
                          const active = senderFilter === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setSenderFilter(opt.id);
                                onEnsureSearchIndex?.();
                              }}
                              className="px-1.5 py-0.5 rounded text-[9.5px] font-medium transition-colors cursor-pointer"
                              style={{
                                backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                                color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Threads vs Messages Results Switcher when searching */}
                  {searchQuery.trim().length > 0 && searchScope !== 'title' && (
                    <div
                      className="grid grid-cols-2 gap-1 p-0.5 rounded-lg border"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        backgroundColor: 'var(--bg-input)',
                      }}
                      role="tablist"
                      aria-label="Search results view"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={resultView === 'threads'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setResultView('threads')}
                        className="flex items-center justify-center gap-1 py-1 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer"
                        style={{
                          backgroundColor:
                            resultView === 'threads' ? 'var(--bg-elevated)' : 'transparent',
                          color:
                            resultView === 'threads'
                              ? 'var(--text-primary)'
                              : 'var(--text-muted)',
                        }}
                      >
                        <MessageSquare className="w-3 h-3" />
                        <span>Threads</span>
                        <span className="font-mono text-[9.5px] opacity-80">
                          {filteredThreads.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={resultView === 'messages'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setResultView('messages');
                          onEnsureSearchIndex?.();
                        }}
                        className="flex items-center justify-center gap-1 py-1 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer"
                        style={{
                          backgroundColor:
                            resultView === 'messages' ? 'var(--bg-elevated)' : 'transparent',
                          color:
                            resultView === 'messages'
                              ? 'var(--text-primary)'
                              : 'var(--text-muted)',
                        }}
                      >
                        <MessageSquareText className="w-3 h-3" />
                        <span>Messages</span>
                        <span className="font-mono text-[9.5px] opacity-80">
                          {totalMessageMatches}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {(searchQuery.trim().length > 0 || isIndexingSearch) && (
                <div
                  className="flex items-center justify-between px-1 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span className="inline-flex items-center gap-1.5 font-mono tabular-nums truncate">
                    {isIndexingSearch && (
                      <Loader2
                        className="w-3 h-3 animate-spin shrink-0"
                        style={{ color: 'var(--accent-primary)' }}
                      />
                    )}
                    {searchQuery.trim().length > 0
                      ? `${filteredThreads.length} ${filteredThreads.length === 1 ? 'thread' : 'threads'} Â· ${totalMessageMatches} ${totalMessageMatches === 1 ? 'msg' : 'msgs'}${
                          isIndexingSearch
                            ? indexingProgress
                              ? ` Â· ${indexingProgress.indexed}/${indexingProgress.total}`
                              : ' Â· indexingâ€¦'
                            : ''
                        }`
                      : indexingProgress
                        ? `Indexing history (${indexingProgress.indexed}/${indexingProgress.total})â€¦`
                        : 'Indexing message historyâ€¦'}
                  </span>
                  {searchQuery.trim().length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSenderFilter('all');
                      }}
                      className="hover:underline cursor-pointer shrink-0 ml-2"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}

              {/* Compact Color-Coded Label Filter Strip */}
              {threads.length > 0 && (
                <LayoutGroup id="sidebar-label-filters" inherit={false}>
                  <div
                    className="flex flex-wrap items-center gap-1 pt-0.5"
                    role="group"
                    aria-label="Filter threads by label"
                  >
                    <motion.button
                      type="button"
                      whileHover={prefersReducedMotion ? undefined : { y: -1, scale: 1.03 }}
                      whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
                      onClick={() => setActiveLabelFilter('all')}
                      className="relative px-2 py-0.5 rounded-md border text-[10.5px] font-medium transition-colors cursor-pointer"
                      style={{
                        borderColor:
                          activeLabelFilter === 'all'
                            ? 'var(--border-strong)'
                            : 'var(--border-subtle)',
                        color:
                          activeLabelFilter === 'all'
                            ? 'var(--text-primary)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {activeLabelFilter === 'all' && (
                        <motion.span
                          layoutId="labelFilterPill"
                          transition={prefersReducedMotion ? { duration: 0.08 } : TAB_SPRING}
                          className="absolute inset-0 rounded-md"
                          style={{ backgroundColor: 'var(--bg-elevated)' }}
                        />
                      )}
                      <span className="relative z-10">All</span>
                    </motion.button>
                    {THREAD_LABELS.map((lbl) => {
                      const count = labelCounts[lbl.id] || 0;
                      const isSelected = activeLabelFilter === lbl.id;
                      return (
                        <motion.button
                          key={lbl.id}
                          type="button"
                          whileHover={prefersReducedMotion ? undefined : { y: -1, scale: 1.03 }}
                          whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
                          onClick={() =>
                            setActiveLabelFilter((prev) => (prev === lbl.id ? 'all' : lbl.id))
                          }
                          className="relative inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-medium transition-colors cursor-pointer"
                          style={{
                            borderColor: isSelected ? lbl.border : 'var(--border-subtle)',
                            color: isSelected ? lbl.color : 'var(--text-muted)',
                          }}
                        >
                          {isSelected && (
                            <motion.span
                              layoutId="labelFilterPill"
                              transition={prefersReducedMotion ? { duration: 0.08 } : TAB_SPRING}
                              className="absolute inset-0 rounded-md"
                              style={{ backgroundColor: lbl.bg }}
                            />
                          )}
                          <span className="relative z-10 inline-flex items-center gap-1">
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: lbl.color }}
                            />
                            <span>{lbl.name}</span>
                            {count > 0 && (
                              <span className="font-mono text-[9.5px] opacity-75">{count}</span>
                            )}
                          </span>
                        </motion.button>
                      );
                    })}
                    {archivedCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowArchived((p) => !p)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-medium transition-colors cursor-pointer"
                        style={{
                          borderColor: showArchived ? 'var(--accent-border)' : 'var(--border-subtle)',
                          backgroundColor: showArchived ? 'var(--accent-soft)' : 'transparent',
                          color: showArchived ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        <Archive className="w-2.5 h-2.5" />
                        <span>Archived ({archivedCount})</span>
                      </button>
                    )}
                  </div>
                </LayoutGroup>
              )}
            </div>
          </div>

          {/* Chat History List / Cross-Thread Message Matches */}
          <div className="flex-1 overflow-y-auto px-3 py-1 space-y-4">
            {isMessagesView ? (
              flatMessageHits.length === 0 ? (
                <div className="px-2 py-8 text-center space-y-2">
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {isIndexingSearch
                      ? 'Searching historical messagesâ€¦'
                      : `No messages match â€œ${searchQuery.trim()}â€`}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchScope('all');
                      setSenderFilter('all');
                      setActiveLabelFilter('all');
                      searchInputRef.current?.focus();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer hover:opacity-90"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <X className="w-3 h-3" />
                    Reset search
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div
                    className="px-1 pb-0.5 flex items-center justify-between text-[10.5px] font-medium"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span>Matching messages</span>
                    <span className="font-mono tabular-nums">{flatMessageHits.length}</span>
                  </div>
                  {flatMessageHits.slice(0, 80).map((hit, idx) => {
                    const isKb = highlightedIndex === idx;
                    const isActiveThread = hit.threadId === activeThreadId;
                    return (
                      <button
                        key={`${hit.threadId}-${hit.messageId}`}
                        ref={(el) => {
                          messageItemRefs.current[hit.messageId] = el;
                        }}
                        type="button"
                        onClick={() => handleJumpToHit(hit.threadId, hit.messageId)}
                        className="w-full text-left px-2.5 py-2 rounded-lg border transition-colors hover:bg-white/[0.04] cursor-pointer space-y-1"
                        style={{
                          backgroundColor: isKb
                            ? 'var(--accent-soft)'
                            : isActiveThread
                              ? 'var(--bg-elevated)'
                              : 'transparent',
                          borderColor: isKb ? 'var(--accent-border)' : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 text-[10.5px]">
                          <span
                            className="font-medium truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {renderHighlightedText(hit.threadTitle, searchQuery)}
                          </span>
                          <span
                            className="font-mono text-[9.5px] shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {formatSearchMatchTime(hit.createdAt)}
                          </span>
                        </div>
                        <div
                          className="text-[11.5px] leading-snug line-clamp-2"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <span
                            className="inline-block px-1 py-0.2 rounded font-mono text-[9.5px] mr-1.5 border"
                            style={{
                              backgroundColor:
                                hit.sender === 'user' ? 'var(--bg-canvas)' : 'var(--accent-soft)',
                              borderColor:
                                hit.sender === 'user'
                                  ? 'var(--border-subtle)'
                                  : 'var(--accent-border)',
                              color:
                                hit.sender === 'user'
                                  ? 'var(--text-secondary)'
                                  : 'var(--accent-primary)',
                            }}
                          >
                            {hit.senderLabel}
                          </span>
                          {renderHighlightedText(hit.snippet, searchQuery)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )
            ) : filteredGroups.length === 0 ? (
              <div className="px-2 py-8 text-center space-y-2">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {searchQuery.trim()
                    ? `No threads match â€œ${searchQuery.trim()}â€`
                    : activeLabelFilter !== 'all'
                      ? `No threads labeled ${getThreadLabelConfig(activeLabelFilter)?.name || activeLabelFilter}`
                      : 'Your conversations appear here'}
                </p>
                {(searchQuery.trim() ||
                  activeLabelFilter !== 'all' ||
                  searchScope !== 'all' ||
                  senderFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchScope('all');
                      setSenderFilter('all');
                      setActiveLabelFilter('all');
                      searchInputRef.current?.focus();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer hover:opacity-90"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <X className="w-3 h-3" />
                    Reset filters
                  </button>
                )}
              </div>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.label} className="space-y-1">
                  <div
                    className="px-2 pb-1 text-[11px] font-medium"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {group.label}
                  </div>
                  {group.items.map((thread) => {
                    const isActive = thread.id === activeThreadId;
                    const isKeyboardHighlighted =
                      highlightedIndex >= 0 &&
                      flatVisibleThreads[highlightedIndex]?.id === thread.id;
                    const contentMatch = searchQuery.trim()
                      ? contentMatchesByThread.get(thread.id)
                      : undefined;
                    const isHitsExpanded = Boolean(expandedHitThreads[thread.id]);
                    const threadLabel = getThreadLabelConfig(thread.label);
                    const isLabelMenuOpen = labelMenuThreadId === thread.id;

                    return (
                      <div
                        key={thread.id}
                        ref={(el) => {
                          threadItemRefs.current[thread.id] = el;
                        }}
                        onClick={() => {
                          if (contentMatch && searchQuery.trim()) {
                            handleJumpToHit(thread.id, contentMatch.topHit.messageId);
                          } else {
                            onSelectThread(thread.id);
                          }
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (contentMatch && searchQuery.trim()) {
                              handleJumpToHit(thread.id, contentMatch.topHit.messageId);
                            } else {
                              onSelectThread(thread.id);
                            }
                          }
                        }}
                        className={`relative group flex items-start justify-between gap-1.5 px-2.5 py-2 rounded-lg text-[13px] transition-colors cursor-pointer hover:bg-white/[0.03] ${
                          isLabelMenuOpen ? 'z-30' : ''
                        }`}
                        style={{
                          color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                          boxShadow:
                            isKeyboardHighlighted && !isActive
                              ? 'inset 0 0 0 1px var(--accent-border)'
                              : undefined,
                          backgroundColor:
                            isKeyboardHighlighted && !isActive
                              ? 'var(--accent-soft)'
                              : undefined,
                        }}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="sidebar-active-thread"
                            transition={TAB_SPRING}
                            className="absolute inset-0 rounded-lg border"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: isKeyboardHighlighted
                                ? 'var(--accent-border)'
                                : 'var(--border-subtle)',
                            }}
                          />
                        )}
                        <div className="relative z-10 flex items-start gap-2 min-w-0 flex-1">
                          <MessageSquare
                            className="w-3.5 h-3.5 mt-0.5 shrink-0"
                            style={{
                              color: isActive
                                ? 'var(--accent-primary)'
                                : threadLabel
                                  ? threadLabel.color
                                  : 'var(--text-muted)',
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            {editingThreadId === thread.id ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const cleaned = editingTitleDraft.trim();
                                  if (cleaned && onRenameThread) {
                                    onRenameThread(thread.id, cleaned);
                                  }
                                  setEditingThreadId(null);
                                }}
                                onClick={(e) => e.stopPropagation()}
                                className="flex items-center gap-1"
                              >
                                <input
                                  type="text"
                                  autoFocus
                                  value={editingTitleDraft}
                                  onChange={(e) => setEditingTitleDraft(e.target.value)}
                                  onBlur={() => {
                                    const cleaned = editingTitleDraft.trim();
                                    if (cleaned && onRenameThread) {
                                      onRenameThread(thread.id, cleaned);
                                    }
                                    setEditingThreadId(null);
                                  }}
                                  className="w-full px-1.5 py-0.5 rounded border text-xs focus:outline-none"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--accent-primary)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                              </form>
                            ) : (
                              <div className="truncate flex items-center gap-1">
                                {thread.pinned && (
                                  <Pin
                                    className="w-3 h-3 shrink-0"
                                    style={{ color: 'var(--accent-primary)' }}
                                  />
                                )}
                                <span className="truncate">
                                  {renderHighlightedText(thread.title, searchQuery)}
                                </span>
                              </div>
                            )}
                            {threadLabel && (
                              <div className="mt-1 flex items-center">
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium leading-none"
                                  style={{
                                    backgroundColor: threadLabel.bg,
                                    borderColor: threadLabel.border,
                                    color: threadLabel.color,
                                  }}
                                >
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{ backgroundColor: threadLabel.color }}
                                  />
                                  <span>{threadLabel.name}</span>
                                </span>
                              </div>
                            )}
                            {contentMatch && (
                              <div className="mt-1 space-y-1">
                                <div
                                  className="flex items-center gap-1.5 text-[11px] leading-snug"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <span className="truncate min-w-0 flex-1">
                                    <span
                                      className="font-mono text-[10px] mr-1"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      {contentMatch.topHit.senderLabel}:
                                    </span>
                                    {renderHighlightedText(contentMatch.topHit.snippet, searchQuery)}
                                  </span>
                                  {contentMatch.matchingMessageCount > 1 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpandedHitThreads((prev) => ({
                                          ...prev,
                                          [thread.id]: !prev[thread.id],
                                        }));
                                      }}
                                      className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9.5px] font-mono tabular-nums leading-none border transition-colors hover:opacity-90 cursor-pointer"
                                      style={{
                                        backgroundColor: isHitsExpanded
                                          ? 'var(--accent-soft)'
                                          : 'var(--bg-canvas)',
                                        borderColor: isHitsExpanded
                                          ? 'var(--accent-border)'
                                          : 'var(--border-subtle)',
                                        color: 'var(--accent-primary)',
                                      }}
                                      title={`${contentMatch.matchingMessageCount} matching messages â€” click to ${isHitsExpanded ? 'collapse' : 'expand'}`}
                                    >
                                      <span>{contentMatch.matchingMessageCount} hits</span>
                                      {isHitsExpanded ? (
                                        <ChevronDown className="w-2.5 h-2.5" />
                                      ) : (
                                        <ChevronRight className="w-2.5 h-2.5" />
                                      )}
                                    </button>
                                  )}
                                </div>

                                {/* Expandable per-message matching snippets */}
                                {isHitsExpanded && contentMatch.hits.length > 1 && (
                                  <div
                                    className="pl-2 border-l space-y-1 pt-0.5"
                                    style={{ borderColor: 'var(--accent-border)' }}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {contentMatch.hits.slice(0, 6).map((hit) => (
                                      <button
                                        key={hit.messageId}
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleJumpToHit(thread.id, hit.messageId);
                                        }}
                                        className="w-full text-left px-1.5 py-1 rounded-md text-[10.5px] leading-snug transition-colors hover:bg-white/[0.06] cursor-pointer block"
                                        style={{ color: 'var(--text-muted)' }}
                                      >
                                        <span
                                          className="font-mono text-[9.5px] mr-1"
                                          style={{
                                            color:
                                              hit.sender === 'assistant'
                                                ? 'var(--accent-primary)'
                                                : 'var(--text-secondary)',
                                          }}
                                        >
                                          {hit.senderLabel}:
                                        </span>
                                        <span className="break-words">
                                          {renderHighlightedText(hit.snippet, searchQuery)}
                                        </span>
                                      </button>
                                    ))}
                                    {contentMatch.hits.length > 6 && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setResultView('messages');
                                        }}
                                        className="px-1.5 py-0.5 text-[10px] font-medium hover:underline cursor-pointer"
                                        style={{ color: 'var(--accent-primary)' }}
                                      >
                                        +{contentMatch.hits.length - 6} more in Messages view â†’
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="relative z-10 flex items-center gap-0.5 shrink-0">
                          {onUpdateThreadLabel && (
                            <div
                              ref={isLabelMenuOpen ? labelMenuRef : undefined}
                              className="relative"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLabelMenuThreadId((prev) =>
                                    prev === thread.id ? null : thread.id,
                                  );
                                }}
                                aria-haspopup="menu"
                                aria-expanded={isLabelMenuOpen}
                                aria-label={`Assign label to ${thread.title}`}
                                title={
                                  threadLabel
                                    ? `Label: ${threadLabel.name} (click to change)`
                                    : 'Assign label'
                                }
                                className={`p-1 rounded transition-opacity hover:bg-white/10 cursor-pointer ${
                                  isLabelMenuOpen || threadLabel
                                    ? 'opacity-90'
                                    : 'opacity-45 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100'
                                }`}
                                style={{
                                  color: threadLabel ? threadLabel.color : 'var(--text-muted)',
                                }}
                              >
                                <Tag className="w-3.5 h-3.5" />
                              </button>

                              <AnimatePresence>
                                {isLabelMenuOpen && (
                                  <motion.div
                                    role="menu"
                                    aria-label={`Labels for ${thread.title}`}
                                    initial={{ opacity: 0, y: 4, scale: 0.96 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0, y: 2, scale: 0.96 }}
                                    transition={{ duration: 0.14 }}
                                    className="absolute right-0 mt-1 w-40 rounded-xl border p-1 shadow-2xl z-50"
                                    style={{
                                      backgroundColor: 'var(--bg-surface-solid)',
                                      borderColor: 'var(--border-strong)',
                                    }}
                                  >
                                    <div
                                      className="px-2 py-1 text-[10px] font-medium border-b mb-1"
                                      style={{
                                        borderColor: 'var(--border-subtle)',
                                        color: 'var(--text-muted)',
                                      }}
                                    >
                                      Assign label
                                    </div>
                                    {THREAD_LABELS.map((lbl) => {
                                      const selected = thread.label === lbl.id;
                                      return (
                                        <button
                                          key={lbl.id}
                                          type="button"
                                          role="menuitemradio"
                                          aria-checked={selected}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onUpdateThreadLabel(
                                              thread.id,
                                              selected ? '' : lbl.id,
                                            );
                                            setLabelMenuThreadId(null);
                                          }}
                                          className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs transition-colors hover:bg-white/[0.06] cursor-pointer"
                                          style={{
                                            color: selected ? lbl.color : 'var(--text-primary)',
                                            backgroundColor: selected ? lbl.bg : 'transparent',
                                          }}
                                        >
                                          <span className="flex items-center gap-2 min-w-0">
                                            <span
                                              className="w-2 h-2 rounded-full shrink-0"
                                              style={{ backgroundColor: lbl.color }}
                                            />
                                            <span className="truncate">{lbl.name}</span>
                                          </span>
                                          {selected && <Check className="w-3 h-3 shrink-0" />}
                                        </button>
                                      );
                                    })}
                                    {threadLabel && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onUpdateThreadLabel(thread.id, '');
                                          setLabelMenuThreadId(null);
                                        }}
                                        className="w-full mt-1 pt-1.5 pb-1 px-2 border-t flex items-center gap-2 text-[11px] transition-colors hover:text-rose-400 cursor-pointer"
                                        style={{
                                          borderColor: 'var(--border-subtle)',
                                          color: 'var(--text-muted)',
                                        }}
                                      >
                                        <X className="w-3 h-3 shrink-0" />
                                        <span>Remove label</span>
                                      </button>
                                    )}
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          )}

                          {onRenameThread && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingThreadId(thread.id);
                                setEditingTitleDraft(thread.title);
                              }}
                              title="Rename conversation"
                              aria-label={`Rename ${thread.title}`}
                              className="opacity-45 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 p-1 rounded hover:bg-white/10 transition-opacity shrink-0 cursor-pointer"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}

                          {onTogglePinThread && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onTogglePinThread(thread.id);
                              }}
                              title={thread.pinned ? 'Unpin conversation' : 'Pin conversation'}
                              aria-label={`${thread.pinned ? 'Unpin' : 'Pin'} ${thread.title}`}
                              className={`p-1 rounded hover:bg-white/10 transition-opacity shrink-0 cursor-pointer ${
                                thread.pinned
                                  ? 'opacity-95'
                                  : 'opacity-45 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100'
                              }`}
                              style={{
                                color: thread.pinned ? 'var(--accent-primary)' : 'var(--text-muted)',
                              }}
                            >
                              <Pin className="w-3 h-3" />
                            </button>
                          )}

                          {onToggleArchiveThread && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleArchiveThread(thread.id);
                              }}
                              title={thread.archived ? 'Unarchive conversation' : 'Archive conversation'}
                              aria-label={`${thread.archived ? 'Unarchive' : 'Archive'} ${thread.title}`}
                              className="opacity-45 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 p-1 rounded hover:bg-white/10 transition-opacity shrink-0 cursor-pointer"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <Archive className="w-3 h-3" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteThread(thread.id);
                            }}
                            aria-label={`Delete ${thread.title}`}
                            className="opacity-45 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 p-1 rounded hover:text-rose-400 transition-opacity shrink-0 cursor-pointer"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          {/* Structured Workspace & Intelligence Navigation Hub */}
          {/* Minimalist Icon-Led Quick Tools Strip */}
          <div
            className="hidden px-3 py-2 border-t flex items-center justify-between gap-1 shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}
            role="toolbar"
            aria-label="Workspace quick tools"
          >
            <motion.button
              type="button"
              onClick={() => onOpenDrawer('roles')}
              whileHover={prefersReducedMotion ? undefined : { y: -1 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              title={`Workspace Role: ${activeRoleName}`}
              aria-label={`Workspace Role: ${activeRoleName}`}
              className="flex-1 h-8 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.045] cursor-pointer touch-manipulation"
              style={{ color: 'var(--text-secondary)' }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            </motion.button>

            {onOpenMemoryInspector && (
              <motion.button
                type="button"
                onClick={onOpenMemoryInspector}
                whileHover={prefersReducedMotion ? undefined : { y: -1 }}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                title={`Memory Bank (${filterVisibleMemories(settings.memories).length}/40)`}
                aria-label="Open Memory Bank"
                className="relative flex-1 h-8 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.045] cursor-pointer touch-manipulation"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Brain className="w-3.5 h-3.5" />
                {filterVisibleMemories(settings.memories).length > 0 && (
                  <span
                    className="ml-1 text-[10px] font-mono tabular-nums"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {filterVisibleMemories(settings.memories).length}
                  </span>
                )}
              </motion.button>
            )}

            <motion.button
              type="button"
              onClick={() => onOpenDrawer('skills')}
              whileHover={prefersReducedMotion ? undefined : { y: -1 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              title={`GitHub Skills (${enabledSkillsCount} active)`}
              aria-label="Open GitHub Skills"
              className="flex-1 h-8 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.045] cursor-pointer touch-manipulation"
              style={{ color: 'var(--text-secondary)' }}
            >
              <BookOpen className="w-3.5 h-3.5" />
            </motion.button>

            <motion.button
              type="button"
              onClick={() => onOpenDrawer('connectors')}
              whileHover={prefersReducedMotion ? undefined : { y: -1 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              title={`Connectors${attachmentsCount > 0 ? ` (${attachmentsCount} queued)` : ''}`}
              aria-label="Open Connectors"
              className="flex-1 h-8 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.045] cursor-pointer touch-manipulation"
              style={{ color: attachmentsCount > 0 ? 'var(--accent-primary)' : 'var(--text-secondary)' }}
            >
              <Plug className="w-3.5 h-3.5" />
            </motion.button>

            <motion.button
              type="button"
              onClick={() => onOpenDrawer('drive')}
              whileHover={prefersReducedMotion ? undefined : { y: -1 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              title={driveConnected ? 'Google Drive (Connected)' : 'Connect Google Drive'}
              aria-label="Google Drive"
              className="flex-1 h-8 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.045] cursor-pointer touch-manipulation"
              style={{ color: driveConnected ? '#16A34A' : 'var(--text-secondary)' }}
            >
              <HardDrive className="w-3.5 h-3.5" />
            </motion.button>

            {onOpenStudyPack && (
              <motion.button
                type="button"
                onClick={onOpenStudyPack}
                whileHover={prefersReducedMotion ? undefined : { y: -1 }}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                title="Study Pack Studio (PDF)"
                aria-label="Open Study Pack Studio"
                className="flex-1 h-8 rounded-lg flex items-center justify-center transition-colors hover:bg-black/[0.045] cursor-pointer touch-manipulation"
                style={{ color: 'var(--text-secondary)' }}
              >
                <GraduationCap className="w-3.5 h-3.5" />
              </motion.button>
            )}
          </div>

          {/* Flat Minimalist Profile Footer (No nested card-in-card) */}
          <div
            className="px-3 py-2.5 border-t shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onOpenSettings}
                className="flex items-center gap-2.5 min-w-0 text-left group cursor-pointer rounded-lg p-1 -ml-1 transition-colors hover:bg-black/[0.035] flex-1"
                title="Account, themes & preferences (âŒ˜,)"
              >
                {settings.customAvatarData ? (
                  <img
                    src={settings.customAvatarData}
                    alt="Profile avatar"
                    className="w-7.5 h-7.5 rounded-full object-cover border shrink-0"
                    style={{ borderColor: 'var(--border-strong)' }}
                  />
                ) : settings.avatarId !== 'crimson-core' ? (
                  <div
                    className={`w-7.5 h-7.5 rounded-full bg-gradient-to-br ${presetAvatar.bg} flex items-center justify-center text-xs font-bold shrink-0`}
                    style={{ color: presetAvatar.fg }}
                  >
                    {presetAvatar.glyph}
                  </div>
                ) : user?.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'User avatar'}
                    referrerPolicy="no-referrer"
                    className="w-7.5 h-7.5 rounded-full object-cover border shrink-0"
                    style={{ borderColor: 'var(--border-strong)' }}
                  />
                ) : (
                  <div
                    className={`w-7.5 h-7.5 rounded-full bg-gradient-to-br ${presetAvatar.bg} flex items-center justify-center text-xs font-bold shrink-0`}
                    style={{ color: presetAvatar.fg }}
                  >
                    {presetAvatar.glyph}
                  </div>
                )}

                <div className="min-w-0">
                  <div
                    className="text-[12.5px] font-medium truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {user ? user.displayName || 'Google Account' : 'Guest Session'}
                  </div>
                  <div
                    className="text-[11px] truncate"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {user ? 'Synced' : 'Local'}
                  </div>
                </div>
              </button>

              {user ? (
                <motion.button
                  type="button"
                  onClick={onSignOut}
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
                  title="Sign Out"
                  aria-label="Sign Out"
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg transition-colors hover:bg-black/[0.05] shrink-0 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <LogOut className="w-3.5 h-3.5" />
                </motion.button>
              ) : (
                <motion.button
                  type="button"
                  onClick={onSignInGoogle}
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                  title="Sign in with Google"
                  className="h-7.5 inline-flex items-center gap-1.5 px-2.5 rounded-lg border text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer hover:border-[var(--accent-border)]"
                  style={{
                    backgroundColor: 'var(--bg-surface-solid)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <LogIn className="w-3 h-3" />
                  <span>Sign in</span>
                </motion.button>
              )}
            </div>
          </div>
        </motion.div>
      </aside>
    </>
  );
};


