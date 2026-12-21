# Ultron AI — Brisk Strong Debate, Concise Verdict & Savage-Wit Normal Mode

Tighten Strong Debate execution speed and enforce crisp, high-impact Final Verdicts while sharpening Normal mode into a razor-sharp, witty mentor that continuously adapts via the daily self-evolution loop—preserving SSE streaming, multi-provider failover, TTS voice compatibility, and every existing backend export.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> All three product choices were confirmed during clarification and govern this plan:

- **Normal Mode Savage Wit Level (Confirmed)**: *Sharp witty mentor with blunt reality checks* — blunt, clever, zero-fluff honesty that cleanly calls out weak assumptions or clichés with dry humor while remaining genuinely helpful and constructive.
- **Strong Debate Speed Strategy (Confirmed)**: *Fast mode* — apply the tighter timeouts (`DEBATE_ROUND1_TIMEOUT_MS = 8500`, `DEBATE_ROUND2_TIMEOUT_MS = 7500`, `DEBATE_JUDGE_TIMEOUT_MS = 14000`, `SECONDARY_PROVIDER_TIMEOUT_MS = 6000`), tighten retry backoff delays, shorten Round 1/Round 2 council bubble targets, and enable low-latency thinking on the Synthesizer (`ThinkingLevel.LOW` on `gemini-4-hydrogen`) for crisp sub-15s verdict delivery.
- **Structured Mentor Cards Scope (Confirmed)**: *Skip mentor cards in Debate Verdict, keep them in Normal mode* — Final Verdicts never emit `:::goal-card` or `:::clarify-card` blocks so they stay tightly focused, while Normal mode retains its structured mentor cards on broad goal/planning prompts.

---

## 1. Overview & Core Concept

- **What It Does**: Upgrades Ultron AI's inference orchestration so Strong Debate completes noticeably faster with punchy, scannable verdicts, and Normal mode delivers higher-signal, wittier, zero-fluff guidance that sharpens itself daily based on user cadence, recurring domains, and feedback ratings.
- **Target Persona**: Builders, learners, and decision-makers who want rapid multi-perspective stress-testing without waiting through slow, essay-length verdicts—and an everyday chat partner that cuts through clichés instead of sounding like generic AI boilerplate.
- **Key Value**: Cuts Strong Debate latency across all four council roles, replaces sprawling verdicts with an immediately readable decision + takeaways, and turns Normal mode into a memorable, evolving sparring partner.

---

## 2. User Experience & Conversational Design

- **Strong Debate Flow (Brisk Council -> Crisp Verdict)**:
  - **Round 1 (Opening Positions)**: Proposer, Challenger, and Analyst stream simultaneously in tighter, punchier 1–2 sentence turns (under ~60 words each) so the council room reads like a real rapid-fire war room rather than stacked mini-essays.
  - **Round 2 (Cross-Talk & Rebuttals)**: Direct `@Proposer` / `@Challenger` / `@Analyst` pushback stays razor-tight (1–2 sentences, under ~55 words) with faster failover if a secondary provider stalls.
  - **Final Verdict (Synthesizer)**: Opens immediately with a 2–3 sentence direct decision, followed by at most 3 short bullet takeaways—and emits a compact Markdown comparison table *only* when the user is comparing distinct options. No `:::goal-card`, no `:::clarify-card`, no filler transitions.
- **Normal Mode Conversational Experience**:
  - **Savage-Witty Mentor Voice**: Reads the user's vibe, opens immediately with a sharp human hook, calls out shaky premises or tired clichés cleanly with dry wit, and lands concrete, genuinely helpful fixes without being abusive or preachy.
  - **Daily Self-Evolution Loop**: Every Normal session silently weaves the user's persisted evolution profile (active days, recurring domains, brief vs. deep cadence, sharp wins, missed blind spots, and trained style rules) into the system prompt so Ultron's edge and blind-spot radar adapt automatically across sessions.
- **Visual & Audio Continuity**: Existing themes, layouts, streaming caret, Council Badges, audio glow rings, and 4-voice TTS synthesis remain completely unchanged—and cleaner, shorter prose makes spoken playback sound noticeably snappier.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Aggressive Debate Latency Budget + Low-Latency Judge**
  - *Chosen Approach*: Set `SECONDARY_PROVIDER_TIMEOUT_MS = 6000`, `DEBATE_ROUND1_TIMEOUT_MS = 8500`, `DEBATE_ROUND2_TIMEOUT_MS = 7500`, `DEBATE_JUDGE_TIMEOUT_MS = 14000`, trim retry backoffs (`[450, 1200]`), tighten Round 1/2 turn word caps, and enable `lowLatency: true` (`ThinkingLevel.LOW`) on the primary Gemini Synthesizer when web grounding is off (and fast fallback cap on secondary providers).
  - *Why*: Eliminates multi-second stalls when free/secondary providers queue up and trims unnecessary thinking overhead on the Synthesizer while keeping Gemini 3.1 Flash Lite and Groq failover intact.
  - *Alternatives Considered*: Keeping `ThinkingLevel.HIGH` on the Synthesizer (slower time-to-first-token and frequently pushes past a 14s timeout) or removing Round 2 cross-talk (loses the signature 2-round council debate).
- **Decision 2 — Strict Verdict Structure Without Mentor Cards**
  - *Chosen Approach*: Instruct the Synthesizer to suppress `:::goal-card` and `:::clarify-card` blocks completely, delivering a 2–3 sentence direct verdict + at most 3 short bullet takeaways + optional comparison table only when comparing options.
  - *Why*: Previously, prepending the shared base mentor system prompt caused the Judge to occasionally emit long multi-section essays or mentor cards after a debate; explicitly overriding card emission in `judgeSystem` guarantees crisp, high-impact verdicts.
  - *Alternatives Considered*: Keeping mentor cards inside Debate verdicts (dilutes conciseness and duplicates the structured Verdict card header/tabs already rendered in the UI).
- **Decision 3 — Blunt Savage Wit Anchored to Daily Evolution**
  - *Chosen Approach*: Upgrade the Normal mode core identity and voice rules to a sharp, witty mentor that exposes weak assumptions and clichés cleanly with dry humor, while reinforcing `buildNormalEvolutionPromptSummary(evolutionProfile)` so learned tone, wins, and past blind spots compound daily.
  - *Why*: Balances sharp personality with real usefulness—never degenerating into unhelpful hostility, and dynamically honoring each user's explicit trained style rules and `Sharp` vs. `Missed` feedback.
  - *Alternatives Considered*: Pure roast persona without mentor guardrails (risks being unhelpful on technical/study questions) or keeping the overly softened tone (lacks the requested sharp edge).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Inference & Streaming Orchestration Flow

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                     Chat Request (Normal / Debate)                      │
└───────────────────┬─────────────────────────────────┬───────────────────┘
                    │                                 │
        ┌───────────▼───────────┐         ┌───────────▼───────────┐
        │     Normal Mode       │         │   Strong Debate Mode  │
        │  (isNormalMode=true)  │         │  (2-Round 4-AI Room)  │
        └───────────┬───────────┘         └───────────┬───────────┘
                    │                                 │
        ┌───────────▼───────────┐         ┌───────────▼───────────┐
        │ Savage-Wit Mentor     │         │ Round 1 (8.5s / 6s)   │
        │ Core Prompt + Daily   │         │ Proposer │ Challenger │
        │ Evolution Profile     │         │     │ Analyst         │
        │ (wins/misses/dials)   │         └───────────┬───────────┘
        └───────────┬───────────┘                     │
                    │                     ┌───────────▼───────────┐
                    │                     │ Round 2 (7.5s / 6s)   │
                    │                     │ Parallel Cross-Talk   │
                    │                     └───────────┬───────────┘
                    │                                 │
                    │                     ┌───────────▼───────────┐
                    │                     │ Synthesizer (14s)     │
                    │                     │ Low-Latency Gemini -> │
                    │                     │ Flash Lite -> Groq    │
                    │                     │ (2-3 sent + <=3 tips) │
                    │                     └───────────┬───────────┘
                    │                                 │
        ┌───────────▼─────────────────────────────────▼───────────┐
        │  Retry & Failover Engine -> Clean Markdown -> SSE + TTS │
        └─────────────────────────────────────────────────────────┘
```

### Data Model & State Compatibility
- **Persisted Evolution Profile**: Continues storing the compact `[EVOLVE_V1]` record inside existing user settings memories (Firestore & guest local storage) with zero schema or security rule changes.
- **SSE Event Contract**: All existing SSE events (`status`, `model_start`, `model_delta`, `model_reset`, `model_done`, `delta`, `reset`, `citations`, `trace`, `done`, `error`) and all exported TypeScript types and functions remain strictly backwards-compatible.
- **TTS & Sanitization Continuity**: Debate turn clamping and response markdown sanitization continue stripping raw symbols and formatting artifacts cleanly so all 4 council TTS voices and normal read-aloud work seamlessly.

### Verification Plan
- Verify TypeScript type-safety (`tsc --noEmit`) and production build compilation cleanly with zero errors.
- Restart the server and run a live check against both Normal mode and Strong Debate endpoints to confirm brisk SSE streaming, concise verdict formatting, savage-wit tone adherence, and zero regressions on existing exports.
