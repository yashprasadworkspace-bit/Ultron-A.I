# Security Summary

## Overview
Completed a full repository-wide security and engineering audit of **ULTRON AI V1** across all backend routes (`server.ts`, `server/providers/*`, `server/ledger.ts`, `server/mediaStore.ts`, `server/urlSafety.ts`, `server/attachmentIngestion.ts`), Firestore security rules (`firestore.rules`, `firebase-blueprint.json`), and frontend components (`src/*`).

## Confirmed & Remediated Vulnerabilities / Defects

1. **Task Checkpoint Recovery Atomicity, Ledger Fail-Loud Hydration & Forensic Quarantine (`server/providers/taskStore.ts`)**
   - **Root Cause**: `reloadTaskStoreFromDisk()` cleared in-memory maps and set `isLoadedFromDisk = true` before completing disk reads, swallowed `persistTaskPlanToDisk()` failures during `running -> unknown_outcome / paused` recovery in `validateLoadedPlan()`, silently fell back to empty maps on corrupted `_execution_ledger.json` or `_approvals.json` files, omitted state fields from `computePlanChecksum()`, and unconditionally deleted (`fs.unlinkSync`) corrupted `.task.json` files.
   - **Remediation**: Rewrote hydration to stage records into temporary maps (`tempTasks`, `tempApprovals`, `tempLedger`), expanded `computePlanChecksum()` to cover all task and step state fields, durably persisted recovered interrupted tasks before publishing in-memory state, quarantined corrupt `.task.json` files to `*.task.json.corrupt.<timestamp>.<hex>`, and enforced fail-loud `TaskPersistenceError` (`LEDGER_CORRUPTED`, `APPROVAL_STORE_CORRUPTED`, `STORAGE_READ_FAILED`) with forensic `.corrupt.` snapshots when ledger or approval stores are unreadable or corrupted.

2. **Media Asset Fail-Closed Authorization Contract (`server.ts`, `server/mediaStore.ts`)**
   - **Root Cause**: `GET /api/media/assets/:assetId` evaluated `(resolved.ownerKey !== undefined && resolved.ownerKey !== gate.caller.key)`, which could permit access if a custom or degraded resolver returned `ownerKey: undefined` or an empty `ownerKey` without `metadataStatus: 'valid'`. Additionally, `saveMediaBuffer()` did not remove the asset file if writing the `.meta.json` sidecar threw an error.
   - **Remediation**: Enforced strict fail-closed validation requiring `resolved.metadataStatus === 'valid' && typeof resolved.ownerKey === 'string' && resolved.ownerKey.trim().length > 0 && resolved.ownerKey === gate.caller.key` (returning HTTP `403` otherwise), and added atomic cleanup of `targetPath` in `saveMediaBuffer()` if sidecar persistence fails.

3. **All-or-Nothing Task Plan Step Validation (`server.ts`, `server/providers/orchestrator.ts`, `server/providers/taskStore.ts`)**
   - **Root Cause**: `POST /api/tasks/plan` and `POST /api/chat` silently filtered out invalid entries from `steps` / `rawTaskSteps` via `.filter(...)`, and `generateTaskPlan()` coerced missing titles to `'Step N'` and silently truncated over-length `title`, `description`, and `actionType` strings.
   - **Remediation**: Removed silent `.filter(...)` on `steps` and `rawTaskSteps`, ensured explicit `steps: []` is forwarded directly to `generateTaskPlan()`, and enforced strict all-or-nothing schema and bounds validation across every element in `steps` (returning HTTP `400` with typed error codes `INVALID_STEP`, `INVALID_STEP_TITLE`, `INVALID_STEP_DESCRIPTION`, `INVALID_ACTION_TYPE`, `EMPTY_STEPS`, `MAX_STEPS_EXCEEDED`).

4. **Frontend V1 Four-Model Lineup & Client Secret Hygiene (`src/components/CommandDock.tsx`, `src/App.tsx`, `src/components/RightContextPanel.tsx`)**
   - **Root Cause**: `STUDIO_MODEL_PILLS` and `StudioModelId` in `src/components/CommandDock.tsx` and `src/App.tsx` listed legacy unapproved model IDs (`gemini-4-neon`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`), and `src/components/RightContextPanel.tsx` referenced those unapproved IDs plus the literal string `GEMINI_API_KEY`.
   - **Remediation**: Aligned `StudioModelId`, `STUDIO_MODEL_PILLS`, `src/App.tsx`, and `src/components/RightContextPanel.tsx` strictly with the approved V1 four-model chat lineup (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`) and removed the secret environment variable name from client source.

5. **Production Server Static Asset Path Resolution (`server.ts`)**
   - **Root Cause**: When compiled to `dist/server.mjs`, `path.resolve(__dirname, 'dist')` resolved to `dist/dist` instead of `dist/`.
   - **Remediation**: Updated `startServer()` in `server.ts` to detect execution from the compiled `dist/` directory and resolve `distPath` accurately.

## PoC Verification

All security invariants and defect remediations were verified with automated, self-contained PoC regression tests in `tests/v1-release-blocker-repair.test.ts`, `tests/phase1-security-hardening.test.ts`, `tests/phase11-capability-intelligence.test.ts`, and `firestore.rules.test.ts`:

- **PoC 1 — Checkpoint Tampering, Quarantine & Corrupted Ledger Fail-Loud (`tests/v1-release-blocker-repair.test.ts` Test 10)**:
  - Tampered with `currentStepIndex` on disk without updating `checksum` -> verified `getTaskPlan()` returns `null` and the file is preserved as `*.task.json.corrupt.<timestamp>.<hex>`.
  - Wrote malformed JSON and invalid records to `_execution_ledger.json` and `_approvals.json` -> verified `reloadTaskStoreFromDisk()` and `getTaskPlan()` deterministically throw `TaskPersistenceError` (`LEDGER_CORRUPTED` / `APPROVAL_STORE_CORRUPTED`, HTTP 500) and preserve `.corrupt.` snapshots without falling back to empty maps.
  - Simulated ungraceful restart with a consequential step in `running` state -> verified durable rewrite to `unknown_outcome` / `paused` on disk.
- **PoC 2 — Media Asset Fail-Closed Ownership (`tests/v1-release-blocker-repair.test.ts` Test 8 & Test 11)**:
  - Verified HTTP `403` when `.meta.json` is missing or corrupted, when `ownerKey` belongs to another user, or when a resolver returns `ownerKey: undefined`, `ownerKey: '   '`, or `metadataStatus: undefined`.
- **PoC 3 — All-or-Nothing Task Plan Step Validation (`tests/v1-release-blocker-repair.test.ts` Test 12)**:
  - Sent mixed valid + malformed step objects and explicit `steps: []` to `POST /api/tasks/plan`, `POST /api/chat`, and `generateTaskPlan()` -> verified deterministic HTTP `400` rejection (`INVALID_STEP`, `INVALID_STEP_TITLE`, `INVALID_STEP_DESCRIPTION`, `INVALID_ACTION_TYPE`, `EMPTY_STEPS`).
- **PoC 4 — Client Secret Hygiene & V1 Four-Model Lineup (`tests/phase1-security-hardening.test.ts` & `tests/v1-release-blocker-repair.test.ts` Test 9)**:
  - Verified zero references to provider API key env var names across all files in `src/` and exact 4-model parity between `V1_APPROVED_CHAT_MODELS` and `STUDIO_MODEL_PILLS`.
