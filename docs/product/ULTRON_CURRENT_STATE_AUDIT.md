# ULTRON AI V1 — Current State Repository & Architecture Audit

**Audit Date:** December 2026  
**Repository:** `https://github.com/nextgentrio565-wq/ultron-ai` (`main` branch, baseline `8ff9f18cabe3c5777ae987effa759fe48b54b6de`)

---

## 1. Repository Structure & Technology Stack

- **Frontend (`/src`)**: React 19 + TypeScript + Vite + Tailwind CSS v4 + Motion (`motion/react`) + Lucide icons.
- **Backend (`/server.ts`, `/server/*`)**: Express + TypeScript (`tsx server.ts`) serving both REST/SSE `/api/*` routes and Vite middleware on port 3000.
- **AI Orchestration (`/server/aiEngine.ts`, `/server/taskEngine.ts`)**:
  - Unified `IntelligenceOrchestrator` and `ModelRouter` across Gemini (`@google/genai`), Groq, OpenRouter, NVIDIA NIM, Cerebras, Mistral, Hugging Face, and Pollinations fallback.
  - 4 Approved V1 Chat Models: `gemini-4-hydrogen`, `gemini-3.1-flash-lite`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`.
  - 5-Agent Council Debate Mode (`Alpha`, `Beta`, `Gamma`, `Delta`, `Judge`) with parallel Round 1 positions, Round 2 rebuttals, and Final Verdict synthesis.
  - Deterministic Task Engine with 6 executable capabilities (`web_research`, `document_analysis`, `structured_calculation`, `artifact_generation`, `memory_retrieval`, `connector_action`), HMAC-SHA256 approval tokens, and SHA-256 persisted plan checksums.
- **Persistence (`/src/lib/storage.ts`, `/firestore.rules`, `/server/skillRegistry.ts`)**:
  - Dual-mode client persistence: Firebase Auth + Cloud Firestore for signed-in users (`creditsRemaining == 25` profile invariant preserved), and `localStorage` guest workspace.
  - Caller-partitioned, file-backed server-side skill registry (`.ultron-skills-store/`) with SHA-256 integrity validation and optimistic concurrency control.

---

## 2. Final Release Hardening Repairs Completed

| Area | Baseline Audit Finding (`8ff9f18`) | Final Release Hardening Resolution |
| :--- | :--- | :--- |
| **Nominatim Throttling & Compliance** | `enforceNominatimRateLimit()` dropped requests arriving within 1100 ms instead of serializing them, and sent placeholder `contact@ultron-ai.local` in `User-Agent`. | Implemented `SerializedRateLimitQueue` (FIFO queue, configurable `minIntervalMs`, injectable clock/scheduler, in-flight query deduplication, `AbortSignal` support, bounded queue size, cache-before-queue lookups) and removed `contact@ultron-ai.local` in favor of validated `NOMINATIM_USER_AGENT` / `NOMINATIM_BASE_URL`. |
| **Routing Provenance & Map Accuracy** | `OpenStreetMapProvider.computeRoute()` multiplied straight-line Haversine distance by `1.24x` (or `233 km` Delhi-Jaipur override) and fabricated turn steps; `GoogleMapsProvider` accepted client-exposed `VITE_GOOGLE_MAPS_API_KEY`. | Added explicit `RouteProvenance` (`verified_provider_route` vs. `estimated_geodesic`), added `OpenSourceRoutingProvider` (`OSRM_BASE_URL`), restricted `GoogleMapsProvider` to server-only `GOOGLE_MAPS_API_KEY`, removed fake road multipliers/steps on geodesic fallback, stripped unverified OSM ratings in `normalizeMapPayload`, and updated `InteractiveMapCard.tsx` to render dashed geodesic lines and **"Open directions in Google Maps"**. |
| **Firestore Security Rule Testing** | `tests/firestore-rules-dirty-dozen.test.ts` evaluated a TypeScript mirror function rather than the real Firestore Rules engine. | Added `firebase.json` and `tests/firestore-rules-emulator.ts` using `@firebase/rules-unit-testing`, wired `npm run test:firestore:emulator` into `package.json` and `.github/workflows/ci.yml` (with `actions/setup-java@v4`), and labeled `tests/firestore-rules-dirty-dozen.test.ts` honestly as a fast static predicate suite. |
| **Skill Lifecycle & Tenant Isolation** | `SkillLifecycleRegistry` was an unmounted in-memory class without per-caller partitioning, disk persistence, or concurrency checks. | Upgraded `server/skillRegistry.ts` with caller-partitioned file persistence (`getCallerSkillRegistry`), optimistic concurrency (`409`), mandatory security inspection, and mounted authenticated `/api/skills/installed`, `/api/skills/install`, `PATCH /api/skills/:id/state`, `PUT /api/skills/:id`, `POST /api/skills/:id/rollback`, and `DELETE /api/skills/:id` routes in `server.ts` and `Drawers.tsx`. |
