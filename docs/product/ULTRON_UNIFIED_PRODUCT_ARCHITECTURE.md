# ULTRON AI — Unified Product Architecture (V1 Command Centre Expansion)

## 1. Architectural Overview

ULTRON AI operates as a **single unified AI command centre** built on React 19, Vite, TypeScript, Tailwind CSS, Express, Google GenAI, Firebase Authentication, and Cloud Firestore.

All interactive studios and assistant capabilities share:
- **One Orchestration Pipeline**: `IntelligenceOrchestrator` $\rightarrow$ `ModelRouter` $\rightarrow$ verified provider adapters and deterministic capability engines.
- **One Approved V1 Chat Model Allowlist**:
  - `gemini-4-hydrogen`
  - `gemini-3.1-flash-lite`
  - `openai/gpt-oss-120b`
  - `openai/gpt-oss-20b`
- **One Security & Identity Boundary**: Server-authoritative `enforceEndpointGate` session/caller resolution paired with strict owner-isolated Cloud Firestore security rules (`firestore.rules`).
- **One Navigation & Conversation Surface**: Unified navigation across:
  1. `AI Workspace` (Conversational Assistant, 5-Agent Council Debate, Deep Research, Document Canvas, Multimodal Attachments, Voice, Skills)
  2. `AI Discovery` (Curated 17-Category AI Tools Directory, Suitability Recommendation Engine, Community Tier Voting & Moderated Reviews, Cached GitHub Repository Intelligence)
  3. `Creative Studio` (Approval-Gated Brand Profile Extractor, 7-Format Marketing Generator, Visual Moodboard & Prompt Studio)
  4. `Development Studio` (Conversational Spec Builder, HTML/CSS/JS Frontend Generator, Isolated `<iframe sandbox="allow-scripts">` Preview, Revision History & Line Diff)
  5. `Automation Studio` (Natural-Language Workflow Compiler backed by `IntelligenceOrchestrator` Task DAG, Checkpoints & Server-Authoritative Approval Gates)
  6. `Learning Studio` (Memory Palace Builder & Recall Grader, SM-2 Spaced Repetition Deck, Skill Learning Roadmap Generator, Box Breathing & Habit Streak Tracker)
  7. `Trading Studio` (Open-Source Engine Audit Matrix, Verified Historical OHLCV Technical Indicators, Deterministic Strategy Backtester, Virtual Paper Trading Simulator with Hard Live-Execution Block)
  8. `World Intelligence` (Conversational Location Intelligence, Nominatim/Overpass Open-Source Discovery, OSRM Road Routing with Explicit Geodesic Fallback Provenance)

---

## 2. Preserved V1 Core Invariants

1. **No Second Orchestration Engine**: Automation Studio compiles natural-language workflows directly into `IntelligenceOrchestrator.planTask()` / `getTaskPlan()` / `approveTask()` / `cancelTask()` plans rather than introducing a competing agent framework.
2. **Five-Member Agent Council Debate**: Preserved intact with the 5 canonical personas (`Systems Architect`, `Empirical Scientist`, `Red-Team Critic`, `Pragmatic Engineer`, `Synthesis Chair`).
3. **Six Executable V1 Task Capabilities**: `web_research`, `document_generation`, `code_analysis`, `location_intelligence`, `data_transformation`, and `system_diagnostics` remain intact with SHA-256 plan checksum verification.
4. **Zero Monetization / Token UI / Paywalls**: No credit counters, token meters, or subscription walls appear in the UI, and Firestore enforces `creditsRemaining == 25` on user profiles.
