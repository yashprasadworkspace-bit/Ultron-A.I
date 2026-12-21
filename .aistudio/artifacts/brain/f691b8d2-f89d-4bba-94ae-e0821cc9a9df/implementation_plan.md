# Phase 11: Capability Intelligence & Adaptive Task Execution (Final Plan)

Comprehensive final implementation plan incorporating all repository verifications, server-authoritative approval renewal rules, unknown-outcome recovery for consequential actions, execution batching limits, and exact file mapping.

## Repository Verification & Architecture Mapping

1. **Existing Interfaces & Functions**:
   - Reuse `IntelligenceOrchestrator`, `ModelRouter`, `SSEWriter`, `classifyChatTask`, and `runNormalMode` in `server/providers/orchestrator.ts`.
   - Reuse `consumeEndpointRateLimit` and `resolveCallerIdentity` in `server/ledger.ts` for caller verification.
   - Reuse existing SSE protocol (`writer.send(event, data)`) without breaking chat events.
2. **Persistence & Ledger (`server/ledger.ts`)**:
   - `server/ledger.ts` manages rate limiting and caller verification. Task execution checkpoints and approval tickets will be stored in an in-memory session/task store with Firestore-ready abstraction in `server/providers/orchestrator.ts` (or a new `server/providers/taskStore.ts`), ensuring session isolation per UID/guest key.
3. **SSE Protocol Compatibility**:
   - New task-related events (`task_plan_created`, `step_status_update`, `approval_required`) will be emitted alongside standard `status`, `delta`, `citations`, `trace`, and `done` events without altering the chat consumer contract.
4. **Tool Support**:
   - All proposed capabilities (web grounding, code synthesis, adaptive context budgeting, multi-model routing) are supported by actual existing V1 tools and adapters. No unsupported external actions or autonomous agents are introduced.

---

## Final Technical Clarifications & Safety Rules

### 1. Approval Renewal
- Expired approval tickets (>15 minutes) are rejected with a 403 / stale error.
- Users can request fresh approval for the same unchanged task step via a dedicated renew action.
- Any change to task step parameters or plan version immediately invalidates previous approvals.
- No silent execution of expired or modified approvals.

### 2. Consequential Action Recovery (`unknown_outcome`)
- Interrupted consequential operations (e.g. network timeout or server restart between dispatch and confirmed completion) transition to an `unknown_outcome` state.
- **Never** automatically retry an action with an `unknown_outcome`.
- A mandatory reconciliation check inspects system state before permitting further execution.
- Exactly-once guarantees are not claimed where underlying APIs cannot guarantee them.

### 3. Execution Duration & Batching
- The 45-second execution limit applies strictly to a single execution batch.
- Longer tasks checkpoint safely after each batch and continue in subsequent bounded batches.
- Completed-step state and approval validity rules are preserved across batch continuations.

---

## Exact Files to Modify or Create

- **Modify**:
  - `server/providers/orchestrator.ts`: Add multi-step task planning, risk classification, approval ticket issuance/verification, state machine transitions, and bounded execution batching.
  - `src/components/CommandDock.tsx`: Integrate task plan preview, inline capability badges, live step progress indicators, approval modal, and pause/resume controls.
- **Create**:
  - `server/providers/taskStore.ts`: Server-side task checkpointing, approval ticket validation, and thread association logic.
  - `tests/phase11-capability-intelligence.test.ts`: Comprehensive regression test suite covering approval bypass, stale approvals, cross-thread access, duplicate execution, cancellation, interrupted execution, corrupted checkpoints, and unknown-outcome recovery.

---

## Complete Test & Acceptance Criteria

1. **Approval Bypass**: Executing a consequential step without a valid server approval token returns 403.
2. **Stale / Modified Approvals**: Replaying an expired approval or an approval for modified parameters is rejected.
3. **Cross-Thread Access**: Accessing task checkpoints across different thread IDs is denied.
4. **Idempotent / Duplicate Safety**: Resuming a task skips completed steps and never re-executes confirmed consequential actions.
5. **Unknown-Outcome Handling**: Interrupted consequential operations correctly enter `unknown_outcome` without auto-retry.
6. **Cancellation & Pause**: Aborting or pausing task execution halts active operations and updates status correctly.
7. **Execution Batching**: Tasks exceeding 45 seconds checkpoint and resume across bounded batches.
8. **Regression Passing**: All Phase 1 through 11 regression tests, TypeScript compilation, and production build pass successfully.
