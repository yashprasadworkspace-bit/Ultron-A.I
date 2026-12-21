# Ultron AI

**Ultron AI** is a unified, multi-model AI workspace combining adaptive reasoning, 4-AI Strong Debate, live web grounding, interactive code sandboxes, Study Pack & PDF generation, neural voice, and Phase 11.1 Adaptive Task Execution behind a single `IntelligenceOrchestrator`.

## Key Capabilities

- **Unified Single-Orchestrator Architecture (`server/providers/`)**: Routes all chat, reasoning, debate, study pack, and task workflows through one `IntelligenceOrchestrator` and `ModelRouter` using the approved V1 four-model chat lineup:
  1. `gemini-4-hydrogen` (Primary chat, grounded web search, code/canvas, Debate Judge, Study Pack)
  2. `gemini-3.1-flash-lite` (Gemini sibling fallback, grounded search fallback, auxiliary text)
  3. `openai/gpt-oss-120b` (Cross-provider reasoning/code fallback, Strong Debate Proposer)
  4. `openai/gpt-oss-20b` (Fast mode, Strong Debate Challenger/Analyst, ultra-fast fallback)
  Dedicated non-chat pipelines (audio transcription, neural TTS, gated media) remain under separate controls.
- **3-Layer Ultron Identity Lock (`server/identityKernel.ts`, `src/lib/textSanitizer.ts`)**: Ensures consistent Ultron AI persona across every provider, streaming SSE chunk, auxiliary workload, and task step while preserving third-person AI discussions and code blocks.
- **4-AI Strong Debate**: Multi-round council synthesis (Logic Checker, Critical Challenger, Fact & Code Verifier, Final Judge Ultron) with structured consensus graphs and verdict cards.
- **Adaptive Task Execution (Phase 11.1)**: Bounded multi-step planning with validated DAG step dependencies, real V1 capability execution (`grounded_search`, `code_synthesis`, `document_analysis`, `reasoning_synthesis`, `canvas_generation`, `study_pack_generation`), truthful rejection of unsupported external/mutating capabilities in V1, caller-scoped local filesystem checkpoints (`.ultron-task-checkpoints/`, `0700`/`0600`), conservative risk classification, server-authoritative approval tokens (`appr_*`), inline step modification, automatic thread hydration on reload, safe pause/resume/cancel, and strict receipt-verified unknown-outcome reconciliation.
  - *Operational Note*: V1 task checkpoints persist on the server's local filesystem (`.ultron-task-checkpoints/`). Multi-instance horizontal scaling requires sticky routing or a shared external checkpoint store in a future release.
- **Workspace & Persistence**:
  - **Guest Mode**: Zero-friction local persistence in IndexedDB (`ultron_ai_workspace_db`) with automatic migration from legacy `localStorage` and quota-safe media pruning.
  - **Signed-In Mode**: Firebase Authentication + Firestore sync with strict owner-only security rules and revocable, expiring public share links.
- **5 Precision Themes**: `Ultron Crimson`, `Gemini Nebula`, `Emerald Matrix`, `Solar Obsidian`, and `Pure Daylight`, all powered by WCAG-verified CSS custom properties.

## Keyboard Shortcuts

- `Cmd/Ctrl + K` — Open sidebar and focus full-text thread search
- `Cmd/Ctrl + Shift + N` — Start a new conversation
- `Cmd/Ctrl + ,` — Toggle Settings
- `Enter` / `Shift + Enter` — Send message / insert newline
- `Escape` — Close open modals/drawers, stop voice playback, or abort active generation

## Environment Variables

Copy `.env.example` to `.env` and configure server-side provider keys as needed:

- `GEMINI_API_KEY` (required for Gemini routing, grounding, voice, and media)
- `GROQ_API_KEY` (required for cross-provider V1 routing via `openai/gpt-oss-120b` and `openai/gpt-oss-20b`)
- `APP_URL` and optional comma-separated `ALLOWED_HOSTS` for Vite dev server host allowlisting

## Local Development & Verification

```bash
# Install dependencies
npm install

# Run full-stack development server (Express + Vite middleware on port 3000)
npm run dev

# Run full automated test suite (Phases 1–11.1, Ultron Identity Lock & V1 Release-Blocker Suite)
npm test

# Run ESLint (including Firebase Security Rules checks) and TypeScript typecheck
npm run lint
npm run typecheck

# Build frontend (dist/index.html) and bundled Node server (dist/server.mjs)
npm run build

# Start production server
npm start
```

See `security_spec.md` for detailed Firestore, backend API, SSRF, task execution, and frontend security invariants.
