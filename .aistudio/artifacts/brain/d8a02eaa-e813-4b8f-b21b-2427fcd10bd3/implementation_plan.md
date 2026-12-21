# Implementation Plan

## Goal

Upgrade ULTRON V1's Reverse Engineering & Autonomous Engineering Studio from an in-memory, sample-dependent demonstration into an honest, usable, durably persisted, caller-isolated engineering environment while preserving the single unified orchestration spine (`IntelligenceOrchestrator` and `ModelRouter`), the exact 4-model V1 chat allowlist (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`), the 6 executable V1 capabilities (`grounded_search`, `document_analysis`, `code_synthesis`, `reasoning_synthesis`, `canvas_generation`, `study_pack_generation`), and the `creditsRemaining == 25` Firestore invariant.

---

## User Review & Critical Decisions

This revised plan preserves all previously approved architectural decisions and incorporates all eight production-readiness and honesty requirements:

1. **Deployment-Safe Persistence Adapter (`EngineeringStorageAdapter`)**: Introduces a formal storage interface that distinguishes verified persistent storage (surviving both process restarts and stateless container redeployments) from ephemeral local container disk (surviving process restarts within the same container instance, but wiped on container replacement/redeployment). Startup health checks verify the configured storage tier and expose an explicit degraded (`degraded_ephemeral_local_disk`) or `unavailable` state when cross-redeployment durability is unverified. The system **never** silently falls back to in-memory Maps or claims cross-redeployment durability without verification evidence.
2. **Bounded Public GitHub Repository Ingestion & Partial Disclosure**: Enforces strict, configurable caps on repository file count (max 400 files), total downloaded bytes (max 15 MB), individual file size (max 512 KB), per-request timeout (10 s), bounded concurrency (max 4 parallel blob requests), and rate-limit backpressure. Any repository exceeding these caps or containing unsupported binary/secret entries is explicitly classified as a **partial ingestion** (`ingestionCompleteness: 'partial'`) with a complete itemized ledger of omitted, unsupported, and excluded files—never described as a complete repository inspection.
3. **Hardened Metadata-First ZIP Extraction**: Inspects ZIP central-directory headers before inflating any entry payload. Rejects duplicate normalized paths, Unicode NFC/NFD normalization collisions, case-folded path collisions, nested archives (`.zip`, `.tar`, `.gz`, `.tgz`, `.bz2`, `.7z`, `.rar`), hard links, symlinks, FIFOs/device/special filesystem entries, absolute paths, and `..` traversal. Uses controlled per-operation temporary staging buffers/directories with atomic promotion and per-workspace locking to prevent extraction races or writes outside the designated isolated workspace.
4. **Exact 7-Tuple Approval Binding & Atomic Single-Use Consumption**: Every approval token is cryptographically bound to the exact 7-tuple:
   `(callerKey, workspaceId, proposalId, baseSnapshotHash, diffHash, targetSnapshotHash, expiresAt)`
   Any modification to the caller, workspace, proposal, base snapshot, unified diff, or target snapshot immediately invalidates the approval. Single-use token consumption is serialized through an in-process per-workspace async mutex and committed atomically to disk before applying changes, preventing concurrent replay races.
5. **Strict Isolated-Workspace Integration Boundary**: Integration (`INTEGRATE`) and rollback (`ROLLBACK`) modify **only** the caller's isolated engineering workspace snapshot. They never silently modify ULTRON's live production source files, the connected GitHub repository, deployment infrastructure, or external services. Any external export, commit, or deployment requires a separate explicit authorization and out-of-band confirmation flow.
6. **Truthful CI Release Gate & Real Firestore Rule Assertions**: Separates CI into modular jobs where `build` runs independently of test outcomes, `firestore-emulator` boots the real Firestore Emulator with Java 21 and verifies that actual security-rule assertions executed and passed (emulator startup alone is never treated as a pass), and the final `release-summary` job inspects every mandatory job outcome—failing immediately if any mandatory job failed, was cancelled, or was skipped.
7. **Auditability, Per-Caller Quotas & Safe Retention Policy**: Enforces per-caller quotas (max 10 workspaces, max 500 files per workspace, max 25 MB persisted storage per caller) with a safe retention policy that **never** deletes active or user-approved work without an explicit caller request or documented retention policy for expired unapproved drafts. Persists an append-only, secret-free audit trail for ingestion, proposals, approvals, integration, rollback, and verification outcomes (recording identifiers, hashes, timestamps, and outcomes while never logging secrets, credentials, or raw approval tokens).
8. **Granular & Honest Static Verification + `ExecutionProvider` Boundary**: Untrusted external code is **never** executed inside the ULTRON server process, and regex source checks **never** fabricate TAP test logs or pass/fail counts. Static verification explicitly separates and reports:
   - **Syntax Parsing**
   - **AST Structural Analysis**
   - **Local Import / Export Graph Checks**
   - **External Dependency Resolution**
   - **Genuine TypeScript Type Checking**
   When required `tsconfig.json` settings or external `node_modules` dependencies are absent in the isolated workspace snapshot, ULTRON reports the exact missing configuration or unresolved package limitation rather than claiming a complete full-program type check.

---

## Deployment Environment Honesty & Guarantees

Rather than pretending container limitations do not exist, ULTRON explicitly identifies what can and cannot be guaranteed in the current deployment environment:

| Requirement | Current Environment Reality | Honest System Classification & Behavior |
| :--- | :--- | :--- |
| **Process-Restart Persistence** | Local container filesystem (`.ultron-engineering-store/`) persists across Node.js process restarts within the same container VM. | **Available (Verified Locally)**: Atomic temp-write + rename and corruption quarantine survive process restarts. |
| **Cross-Redeployment Persistence** | Cloud Run / AI Studio stateless container redeployments replace the container filesystem unless an external durable store or persistent volume mount is attached and verified. | **Cannot be guaranteed by local disk alone (`degraded_ephemeral_local_disk`)**: `EngineeringStorageAdapter` probes storage provenance on startup and reports `survivesProcessRestart: true, survivesRedeployment: false, status: 'degraded_ephemeral_local_disk'` unless a verified external persistent volume/backend is mounted, never claiming cross-redeployment durability without proof. |
| **Untrusted External Runtime / Test Execution** | The Node.js application container does not provide an unprivileged nested OS container or micro-VM sandbox for executing arbitrary third-party test suites safely. | **Cannot be guaranteed in-process (`Unavailable` / `Requires external service`)**: `ExecutionProvider` refuses to execute untrusted repository scripts in-process and reports `Unavailable` instead of fabricating TAP output or test counts. |
| **Full TypeScript Type Checking of External Repos** | External repositories retrieved via GitHub/ZIP do not have their third-party `node_modules` installed inside the isolated snapshot. | **Partially Implemented (`limited_by_missing_external_dependencies`)**: Runs genuine TypeScript AST/semantic diagnostics on isolated files while explicitly enumerating unresolved external package imports and missing `tsconfig.json` context rather than claiming a complete full-dependency type check. |
| **Local Firestore Java Emulator vs. GitHub Actions CI** | The AI Studio preview container image has no `java` binary installed, whereas GitHub Actions `ubuntu-latest` provisions Temurin Java 21. | **Blocked Locally by Missing Java Binary / Verified in CI**: Local `npm test` runs static & structural rule checks; CI runs `firebase emulators:exec` with mandatory assertion execution verification. |

---

## Target Architecture & Security Model

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                         Unified Studio UI & API Surface                      │
│  • Manual demonstration trigger (no auto-execution on mount)                 │
│  • Explicit unchecked authorization gate required before ingestion           │
│  • Storage durability badge, quota meter & partial-ingestion ledger display  │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ Caller-Authenticated Request
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                  Bounded Multi-Source Ingestion & Manifest Layer             │
│  [Public GitHub URL -> Commit SHA]   [Hardened ZIP Parser (Metadata-First)]  │
│  • Max 400 files / 15 MB / 512 KB    • Rejects NFC collisions, nested zips,  │
│  • 10s timeout, 4x concurrency       • hard/symlinks, special entries, slip  │
│  [Pasted Files / DDL / OpenAPI]      [SSRF-Safe Public Website Surface]      │
│                               │                                              │
│                               ▼                                              │
│          Immutable Content-Hashed Source Manifest (Strict Lineage)           │
│     • Explicit completeness state: 'complete' vs 'partial' + omitted ledger  │
│     • No silent sample fallback when inputs fail or are missing              │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ Exact Snapshot Binding
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│          EngineeringStorageAdapter & Caller-Isolated Workspace Ledger        │
│  • Explicit durability classification: Verified Persistent vs Ephemeral Disk │
│  • Per-caller quotas (workspaces, file count, total bytes) & retention rules │
│  • Atomic temp-write + rename persistence with corruption quarantine         │
│  • 7-Tuple Approval Binding: (caller, ws, proposal, baseHash, diffHash,      │
│    targetHash, expiry) + atomic single-use consumption under workspace mutex │
│  • Strict boundary: INTEGRATE/ROLLBACK mutate isolated workspace ONLY        │
│  • Secret-free append-only Audit Trail for all lifecycle transitions         │
└───────────────┬───────────────────────────────────────────────┬──────────────┘
                │                                               │
                ▼                                               ▼
┌───────────────────────────────────────────┐   ┌──────────────────────────────┐
│     Granular Static & Execution Gate      │   │  9-Stage Continuous Engine   │
│  1. Syntax Parse   2. AST Structure       │   │  OBSERVE ─▶ ... ─▶ HUMAN     │
│  3. Local Imports  4. Dependency Check    │   │  APPROVAL ─▶ INTEGRATE       │
│  5. TypeCheck (reports missing external   │   │  Backed by real isolated     │
│     types & config honestly)              │   │  workspace artifacts         │
│  • External runtime -> Unavailable        │   │                              │
└───────────────────────────────────────────┘   └──────────────────────────────┘
```

### Security & Integrity Guarantees
- **Input Validation, Bounded Ingestion & Archive Hardening**:
  - Every GitHub owner, repository, and ref is validated against strict patterns and fetched with a 10-second per-request timeout, max 4 concurrent requests, rate-limit budget checks, max 400 files, max 512 KB per file, and max 15 MB total downloaded bytes. Any truncated or filtered retrieval is marked `partial` with every omitted, unsupported, or excluded file and reason recorded.
  - ZIP archives are parsed by inspecting the central directory prior to inflation. Every entry path is normalized with Unicode NFC and POSIX separators, and checked for exact, case-folded, and NFC collisions against all prior entries in the archive. Entries are rejected if they contain `..`, leading `/`, Windows drive prefixes, null bytes, symlinks, hard links, special device/FIFO/socket mode bits, nested archive extensions (`.zip`, `.tar`, `.gz`, `.tgz`, `.bz2`, `.7z`, `.rar`), or expansion ratios exceeding 20x. Extraction uses an isolated temporary staging context and atomically promotes validated files into the caller's workspace under a lock.
- **No Silent Fallback & Provenance Honesty**: Ingestion failures fail loudly with structured error codes and remediation guidance. Embedded sample repositories are used only when explicitly requested by sample ID.
- **Deployment-Safe Storage Classification, Quotas & Secret-Free Audit Trail**:
  - `EngineeringStorageAdapter` verifies write/read round-trips and classifies durability honestly (`verified_persistent_storage`, `degraded_ephemeral_local_disk`, or `unavailable`), refusing silent in-memory fallback.
  - Per-caller quotas enforce hard caps on workspaces, files, and total bytes. Active or human-approved workspaces are never auto-evicted.
  - Every lifecycle operation appends a secret-free audit record (scrubbing raw approval tokens, credentials, and `.env` patterns) persisted atomically alongside caller state.
- **Exact 7-Tuple Approval Binding & Atomic Single-Use Consumption**:
  - Approval tokens are generated server-side using 256-bit cryptographic randomness and stored as a SHA-256 commitment bound to:
    1. `callerKey`
    2. `workspaceId`
    3. `proposalId`
    4. `baseSnapshotHash`
    5. `diffHash` (SHA-256 of the canonical unified diff)
    6. `targetSnapshotHash` (SHA-256 of the resulting workspace tree if applied)
    7. `expiresAt`
  - Under the per-workspace async mutex, approval verification checks all 7 bound values, compares the token commitment via `crypto.timingSafeEqual`, persists `consumedAt` atomically before applying changes, and rejects any concurrent or subsequent replay (`409 APPROVAL_TOKEN_ALREADY_CONSUMED` or `409 APPROVAL_BINDING_MISMATCH`).
- **Strict Isolated Integration Boundary**: `INTEGRATE` and `ROLLBACK` operate strictly on the isolated workspace's virtual file snapshot and never write to ULTRON's live source tree, git repository, or external services.

---

## Component & Feature Breakdown

### 1. Truthfulness Repair & CI Release Gate Hardening
- Remove simulated regex-driven "test runners" that fabricate TAP logs and passed/failed counts; ensure every verification summary reports only authentic diagnostics or honest `Unavailable` execution status.
- Remove automatic demonstration execution on Studio mount and default the authorization confirmation checkbox to **unchecked**.
- Add pinned `firebase-tools` to dev dependencies and update the lockfile cleanly.
- Refactor the CI workflow into modular jobs (`install`, `eslint`, `typecheck`, `tests`, `firestore-emulator`, `build`, and `release-summary`):
  - `build` depends only on `install` so production bundle verification always runs independently of unrelated test failures.
  - `firestore-emulator` boots the real Firestore Emulator with Java 21, executes the `@firebase/rules-unit-testing` suite, and asserts that actual security-rule test cases executed and passed (failing if zero assertions ran).
  - `release-summary` depends on `[eslint, typecheck, tests, firestore-emulator, build]` with `if: always()` and explicitly verifies that every mandatory job has `result == 'success'`, failing the workflow if any mandatory job failed, was cancelled, or was skipped.

### 2. Bounded Multi-Source Project Ingestion & Source Continuity
- **Public GitHub Repository Ingestion**:
  - Validate canonical GitHub URLs plus optional branch/tag/commit references without credential prompts.
  - Resolve the default branch and exact commit SHA via existing SSRF-hardened HTTPS fetches.
  - Enforce hard ingestion bounds (max 400 files, max 512 KB/file, max 15 MB total, 10 s per-request timeout, concurrency limit of 4, rate-limit handling).
  - Record provenance metadata (`owner`, `repo`, `branch`, `commitSha`, `retrievedAt`, `ingestionCompleteness: 'complete' | 'partial'`, `omittedFiles: Array<{ path, category: 'omitted_limit' | 'unsupported_type' | 'excluded_secret', reason }>`).
- **Hardened ZIP Archive Upload & Inspection**:
  - Inspect central directory metadata before inflating any entry.
  - Reject path traversal, absolute paths, symlinks, hard links, special file modes, Unicode NFC normalized path collisions, duplicate case-folded paths, nested archives, secret/credential files (`.env*`, `*.pem`, `*.key`, `id_rsa*`, credentials JSON), oversize payloads, and >20x expansion ratios.
  - Stage extracted buffers in an isolated temporary context and promote atomically into the workspace manifest under lock, returning a complete ledger of ingested vs. omitted/unsupported/excluded entries.
- **Structured Text, SQL DDL, OpenAPI & Website Surface Analysis**:
  - Extract real files, API endpoints, database entities, dependency manifests, and AST-derived symbols/edges.
  - Route public website URLs strictly through DNS-pinned SSRF protection while bounding findings to observable public HTML/headers without claiming backend recovery.
- **Immutable Source Manifests**:
  - Compute per-file SHA-256 hashes and a deterministic root manifest hash (`sourceManifestHash`) stored with the analysis record, including completeness status (`complete` vs. `partial`). Workspace creation requires and clones the exact manifest from that analysis record without sample substitution.

### 3. Deployment-Safe Storage Adapter, Quotas, 7-Tuple Approvals & Rollback
- Implement `EngineeringStorageAdapter` supporting verified local filesystem persistence with startup durability probing (`degraded_ephemeral_local_disk` vs. `verified_persistent_storage` vs. `unavailable`), atomic temp-file writes + rename, corruption quarantine (`.corrupt.<timestamp>`), and explicit degraded/unavailable reporting without silent in-memory fallback.
- Enforce per-caller quotas (max 10 workspaces, max 500 files per workspace, max 25 MB total storage) and safe retention policies that never delete active or human-approved workspaces while allowing explicit cleanup of expired unapproved drafts.
- Store immutable original file snapshots separately from working isolated copies and compute real line-by-line unified diffs (`diffHash`) from actual file contents.
- Enforce 7-tuple approval binding `(callerKey, workspaceId, proposalId, baseSnapshotHash, diffHash, targetSnapshotHash, expiresAt)` with atomic single-use mutex protection and constant-time token comparison.
- Ensure `INTEGRATE` and `ROLLBACK` mutate only the isolated workspace files, verifying that rollback restores exact baseline file contents and matches `baseSnapshotHash`.
- Persist a secret-free audit trail per caller recording every lifecycle event and outcome.

### 4. Execution Provider Boundary & Granular Static Verification
- Introduce a clear `ExecutionProvider` and `StaticVerificationReport` contract that distinguishes:
  - **1. Syntax Parsing**: Verifies whether source files parse cleanly without syntax errors using the TypeScript parser.
  - **2. AST Structural Analysis**: Extracts functions, classes, interfaces, and control-flow/security patterns directly from the AST.
  - **3. Local Import / Export Graph Check**: Verifies whether relative module imports (`./*`, `../*`) resolve to actual files present in the ingested source manifest and whether named exports match.
  - **4. External Dependency Resolution Check**: Inspects `package.json` and external bare specifiers, explicitly reporting which third-party packages are unbundled in the isolated snapshot.
  - **5. Genuine TypeScript Type Checking**: Runs the TypeScript compiler semantic checker against the isolated files, explicitly reporting whether type checking is `complete` (self-contained files with full types) or `limited_by_missing_config_or_dependencies` (listing missing `tsconfig.json` or external `node_modules` packages rather than claiming a complete full-program type check).
  - **Sandboxed Runtime Execution**: Reports `Unavailable` (`requires_external_container_sandbox`) for arbitrary third-party test execution rather than running untrusted code in-process or faking TAP output.

### 5. Artifact-Backed 9-Stage Continuous Improvement Engine
```
OBSERVE ─▶ DIAGNOSE ─▶ PROPOSE ─▶ IMPLEMENT (ISOLATED) ─▶ TEST (STATIC / HONEST)
                                                                 │
INTEGRATE ◀─ HUMAN APPROVAL (7-TUPLE SINGLE-USE) ◀─ SECURITY ◀─ BENCHMARK
(ISOLATED WS ONLY)                                   REVIEW
```
- Back all 9 stages (`OBSERVE`, `DIAGNOSE`, `PROPOSE`, `IMPLEMENT`, `TEST`, `BENCHMARK`, `SECURITY_REVIEW`, `HUMAN_APPROVAL`, `INTEGRATE`) with persisted isolated workspace artifacts, content-derived SHA-256 snapshot hashes, diff hashes, 7-tuple approval tokens, and secret-free audit trail entries.
- Guarantee that Stage 9 (`INTEGRATE`) applies changes strictly inside the isolated workspace snapshot and never mutates ULTRON's live server codebase, connected GitHub repository, or external infrastructure.

### 6. UI Clarity, Capability Honesty & Documentation Alignment
- Update the Development & Reverse Engineering Studio UI using existing theme variables, crisp 1px borders, tabular monospace counters, explicit loading/empty/error states, and zero unnecessary pills:
  - Manual button to trigger the sample demonstration workflow (never auto-triggered on mount).
  - Unchecked-by-default authorization confirmation checkbox.
  - Storage durability status banner (`Degraded: Ephemeral Container Disk` vs. `Verified Persistent Storage`), per-caller quota usage indicator, and secret-free audit trail viewer.
  - Multi-source selector (Public GitHub URL, ZIP Archive upload, Pasted Code/Specs, SQL/OpenAPI, Public Website URL, or Explicit Sample Repository).
  - Explicit display of commit SHA, manifest hash, `complete` vs. `partial` ingestion status, omitted/unsupported/excluded files ledger, real unified diffs, granular 5-stage static verification breakdown (Syntax / AST / Imports / Dependencies / TypeCheck limitations), 7-tuple approval binding status, and isolated-workspace-only integration notice.
- Align the Capability Honesty Matrix and product verification documents with the exact runtime behavior and deployment guarantees.

---

## Verification Strategy & Acceptance Criteria

### Automated Regression Suite
1. **Deployment-Safe Storage, Quotas & Secret-Free Audit Trail**:
   - Storage adapter accurately classifies local container disk (`survivesProcessRestart: true, survivesRedeployment: false, status: 'degraded_ephemeral_local_disk'`) vs. verified cross-redeployment storage vs. unavailable state, with zero silent in-memory fallback.
   - Data survives simulated server restarts (`reloadEngineeringStoreFromDisk()`).
   - Corrupted JSON store files are quarantined to `.corrupt.*` without crashing startup.
   - Per-caller workspace, file-count, and byte quotas reject over-quota writes while protecting active and human-approved workspaces from deletion.
   - Audit trail records ingestion, proposal, approval, integration, rollback, and verification events with IDs, timestamps, and outcomes, and is verified to contain zero raw approval tokens, credentials, or secrets.
2. **Bounded GitHub Ingestion & Partial-Ingestion Honesty**:
   - Validates GitHub URLs, resolves branch + immutable commit SHA, enforces file-count/byte/timeout/concurrency caps, marks truncated or filtered retrievals as `partial` with an itemized omitted/excluded/unsupported files list, and fails loudly on missing/private repos without sample fallback.
3. **Hardened Metadata-First ZIP Extraction**:
   - Rejects ZIP Slip (`../`), absolute paths, symlinks, hard links, special filesystem entries, duplicate case-folded paths, Unicode NFC normalization collisions, nested archives (`.zip`/`.tar.gz`), decompression bombs (>20x ratio), oversize payloads, and secret files (`.env`, `.pem`, `.key`).
4. **Source Continuity & Granular Static Verification**:
   - Reimplementation workspace clones the exact `sourceManifestHash` from the analysis record; original snapshot files remain untouched when isolated working copies are patched.
   - Static verification distinctly reports Syntax parsing, AST analysis, Local Import/Export resolution, External Dependency resolution, and TypeScript semantic checking—explicitly reporting missing `tsconfig.json` or external `node_modules` limitations rather than claiming a complete type check.
   - `ExecutionProvider` reports `Unavailable` for untrusted external runtime execution and never emits fabricated TAP logs or fake pass counts.
5. **Exact 7-Tuple Approval Binding, Atomic Concurrency & Isolated Boundary**:
   - Rejects approvals with missing, wrong, expired, already-consumed, or cross-caller tokens.
   - Rejects approvals if `workspaceId`, `proposalId`, `baseSnapshotHash`, `diffHash`, or `targetSnapshotHash` changes after token issuance.
   - Concurrent approval requests for the same token allow at most one to succeed while concurrent replays fail deterministically.
   - `INTEGRATE` and `ROLLBACK` modify only the isolated workspace snapshot (never ULTRON production files or external services) and verify exact hash restoration on rollback.
6. **Truthful CI Release Gate & V1 Invariants**:
   - ESLint (code + Firestore rules), TypeScript strict check, full unit/integration test suite, real Firestore Emulator assertion suite (verifying actual security-rule assertions executed), and independent production build (`npm run build`) all pass, with `release-summary` failing if any mandatory job fails or is skipped.
   - Exact 4-model V1 allowlist, 6 executable V1 capabilities, single `IntelligenceOrchestrator`/`ModelRouter`, and Firestore `creditsRemaining == 25` invariant remain 100% intact.
