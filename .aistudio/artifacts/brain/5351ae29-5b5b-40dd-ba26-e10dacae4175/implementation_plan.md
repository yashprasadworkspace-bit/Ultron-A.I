# Implementation Plan

## Goal

Upgrade ULTRON V1's Reverse Engineering & Autonomous Engineering Studio from an in-memory, sample-dependent demonstration into an honest, usable, durably persisted, caller-isolated engineering environment while preserving the single unified orchestration spine, exact 4-model V1 chat allowlist (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`), 6 executable V1 capabilities, and the `creditsRemaining == 25` Firestore invariant.

---

## User Review & Critical Decisions

Because the clarifying questions were skipped, this plan adopts the safest defaults aligned with production security and architectural honesty:

1. **Untrusted Code Execution Boundary (`ExecutionProvider`)**: Arbitrary code from external repositories, ZIP uploads, or pasted specs will **never** be executed directly inside the ULTRON server process, and regex-based source scans will **never** fabricate TAP test output or pass/fail counts. Instead, ULTRON performs non-executing static validation (TypeScript compiler AST diagnostics, import/export verification, and syntax checks) while reporting external test-suite execution as **Unavailable** unless a dedicated OS/container sandbox provider is configured.
2. **Public GitHub & Safe ZIP Ingestion Limits**: GitHub ingestion targets public repositories via SSRF-protected requests without prompting for user credentials, resolving and pinning an immutable commit SHA. ZIP archive uploads enforce bounded limits (10 MB compressed payload, 25 MB extracted total, 500 entries maximum, and a 20x expansion ratio cap) and reject traversal paths, symlinks, and secret/credential files.
3. **CI Pipeline Repair & Job Isolation**: Pin the Firebase CLI (`firebase-tools`) in development dependencies so the real Firestore Emulator test suite runs reliably in CI alongside Java 21, and split CI into independent staged jobs so the production build runs independently even if an upstream test gate reports an issue.

> **Trade-off Note**: Avoiding a heavy native-addon or Docker-in-Docker runner keeps the Node deployment portable and eliminates arbitrary RCE risk inside the app server, at the cost that external repo unit tests require connecting an external container runner before runtime execution is marked `Available`.

---

## Target Architecture & Security Model

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                         Unified Studio UI & API Surface                      │
│  • Manual demonstration trigger (no auto-execution on mount)                 │
│  • Explicit unchecked authorization gate required before ingestion           │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ Caller-Authenticated Request
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                    Multi-Source Ingestion & Manifest Layer                    │
│  [Public GitHub URL -> Commit SHA]   [Bounded ZIP Parser (No Symlinks/Slip)] │
│  [Pasted Files / DDL / OpenAPI]      [SSRF-Safe Public Website Surface]      │
│                               │                                              │
│                               ▼                                              │
│          Immutable Content-Hashed Source Manifest (Strict Lineage)           │
│     • No silent sample fallback when inputs fail or are missing              │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ Exact Snapshot Binding
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│            Caller-Isolated Durable Workspace & Snapshot Ledger               │
│  • Atomic temp-write + rename persistence with corruption quarantine          │
│  • Per-caller directory partitioning & workspace operation locking            │
│  • Real unified diffs (LCS/hunk generator) & untouched original snapshots    │
│  • Content-derived SHA-256 pre/post snapshots with real file rollback        │
│  • Server-issued single-use, expiring, constant-time approval tokens         │
└───────────────┬───────────────────────────────────────────────┬──────────────┘
                │                                               │
                ▼                                               ▼
┌───────────────────────────────────────────┐   ┌──────────────────────────────┐
│       Static Analysis & Execution Gate     │   │  9-Stage Continuous Engine   │
│  • TypeScript Compiler API AST checks     │   │  OBSERVE ─▶ ... ─▶ HUMAN     │
│  • ExecutionProvider abstraction:         │   │  APPROVAL ─▶ INTEGRATE       │
│    - Local/Permitted verified checks      │   │  Backed by real isolated     │
│    - External untrusted -> Unavailable    │   │  workspace artifacts         │
└───────────────────────────────────────────┘   └──────────────────────────────┘
```

### Security & Integrity Guarantees
- **Input Validation & Archive Hardening**: Every GitHub owner/repository/ref, website URL, uploaded archive entry, and pasted file path is strictly normalized and validated. ZIP central-directory parsing inspects entry metadata before inflating, blocking `..` traversal, absolute paths, symlinks, unsupported binaries, `.env`/key/certificate files, excessive entry counts, and decompression bombs.
- **No Silent Fallback & Provenance Honesty**: Ingestion failures fail loudly with structured error codes and remediation guidance. Embedded sample repositories are only used when explicitly selected as a named sample preset.
- **Data Exposure & Caller Partitioning**: All analyses, source snapshots, workspaces, diffs, approval tokens, and continuous-improvement proposals are partitioned by authenticated caller identity and rejected on cross-caller access attempts.
- **Atomic Durable Persistence**: State is written via staging temp files + atomic rename with per-workspace async locks and SHA-256 integrity checks; unreadable or corrupted store files are quarantined rather than crashing startup or silently wiping data.
- **Server-Authoritative Approval & Real Rollback**: Approval challenges generate server-side cryptographic random tokens bound to caller, proposal, target snapshot hash, expiration window, and single-use consumption verified via constant-time comparison (`crypto.timingSafeEqual`). Rollback restores exact pre-integration file contents and verifies the restored tree hash matches the recorded baseline snapshot hash.

---

## Component & Feature Breakdown

### 1. Truthfulness Repair & CI Pipeline Stabilization
- Remove simulated regex-driven "test runners" that fabricate TAP logs and passed/failed counts; ensure every verification summary reports only authentic diagnostics or honest `Unavailable` execution status.
- Remove automatic demonstration execution on Studio mount and default the authorization confirmation checkbox to **unchecked**.
- Add pinned `firebase-tools` to dev dependencies (updating the lockfile cleanly) and verify Firestore Emulator execution paths.
- Refactor the CI workflow into modular jobs (`install`, `eslint`, `typecheck`, `tests`, `firestore-emulator`, `build`, and `release-summary`) so lint, typecheck, unit tests, Java-backed Firestore Emulator rules tests, and production bundle verification execute cleanly with independent build visibility.

### 2. Real Multi-Source Project Ingestion & Source Continuity
- **Public GitHub Repository Ingestion**: Validate canonical GitHub URLs plus optional branch/tag/commit references without credential prompts. Resolve the default branch and exact commit SHA via existing SSRF-hardened HTTPS fetches, download and inspect repository files pinned to that commit SHA, record provenance metadata (owner, repo, branch, commit SHA, retrieval timestamp), and return explicit structured errors on missing/private/unreachable repos or timeouts.
- **Safe ZIP Archive Upload & Inspection**: Add an endpoint/payload contract accepting bounded archive uploads with strict size, file-count, and expansion-ratio enforcement, returning clear lists of ingested files alongside excluded/skipped/unsupported entries.
- **Structured Text, SQL DDL, OpenAPI & Website Surface Analysis**: Upgrade parsers to extract real files, API endpoints, database entities, dependency manifests, and AST-derived symbols/edges; route public website URLs strictly through existing DNS-pinned SSRF protection while explicitly bounding findings to observable public HTML/headers without claiming backend recovery.
- **Immutable Source Manifests**: Hash each file and compute an overall deterministic manifest hash stored alongside the analysis record. Reimplementation and workspace creation must require and clone the exact manifest from that analysis record rather than swapping in embedded sample fixtures.

### 3. Durable Engineering Workspace, Diffs, Approvals & Rollback
- Replace in-memory stores with durable disk-backed storage (in an ignored local store directory) using atomic temp-file writes, corruption quarantine, caller partitioning, and per-workspace async locks to prevent lost updates under concurrent writes.
- Store immutable original file snapshots separately from working sandbox copies and compute real line-by-line unified diffs from actual file contents.
- Enforce server-authoritative approval lifecycle rules: server-generated single-use tokens with TTL expiration, constant-time validation, rejection of expired/replayed/cross-caller/tampered-hash approvals, and transactional file-level rollback that restores exact original content and confirms hash equality.

### 4. Execution Provider Boundary & Static Verification
- Introduce a clear `ExecutionProvider` abstraction:
  - **Static Verification Mode**: Uses the installed TypeScript compiler API and static analyzers in-process (without executing untrusted code) to report genuine syntax/type diagnostics, line counts, and structural findings.
  - **Sandboxed Runtime Mode**: Checks whether an isolated container/sandbox runner is configured; when absent (default in containerless environments), returns `Unavailable` with clear operational rationale rather than pretending untrusted tests ran.
  - **Self-Check Isolation**: Running ULTRON's own repository regression checks runs exclusively against verified internal test suites and never claims to validate arbitrary external projects unless explicitly targeted and isolated.

### 5. Artifact-Backed 9-Stage Continuous Improvement Engine
```
OBSERVE ─▶ DIAGNOSE ─▶ PROPOSE ─▶ IMPLEMENT (ISOLATED) ─▶ TEST (REAL/HONEST)
                                                                 │
INTEGRATE ◀─ HUMAN APPROVAL (SINGLE-USE TOKEN) ◀─ SECURITY ◀─ BENCHMARK
                                                   REVIEW
```
- Back all 9 stages (`OBSERVE`, `DIAGNOSE`, `PROPOSE`, `IMPLEMENT`, `TEST`, `BENCHMARK`, `SECURITY_REVIEW`, `HUMAN_APPROVAL`, `INTEGRATE`) with persisted workspace artifacts, real content-derived SHA-256 snapshot hashes, genuine diff generation, and real isolated file application/restoration.
- Maintain strict separation between the Continuous Improvement Engine and ULTRON's core `IntelligenceOrchestrator` / `ModelRouter` pipeline.

### 6. UI Clarity, Capability Honesty & Documentation Alignment
- Redesign the Development & Reverse Engineering Studio controls cleanly using existing theme variables, crisp 1px borders, tabular monospace counters for hashes/stats/diffs, explicit loading/empty/error states, and zero unnecessary pills or auto-running banners:
  - Explicit manual button to run the sample workflow when desired.
  - Multi-source selector (Public GitHub URL, ZIP Archive upload, Pasted Code/Specs, SQL/OpenAPI, Public Website URL, or Explicit Sample Repository).
  - Transparent display of commit SHA/manifest hash, excluded files list, real unified diffs, static diagnostics vs. external execution `Unavailable` disclosures, approval token status, and rollback snapshot hash verification.
- Align the Capability Honesty Matrix and product verification documents with the exact runtime behavior, explicitly noting local container constraints (e.g., Java absence in the preview container vs. CI emulator coverage, and OS container isolation requirement for untrusted runtime execution).

---

## Verification Strategy

- **New Comprehensive Regression Suite**: Verify all critical scenarios deterministically without mocks masking real behavior:
  - Public GitHub URL validation, commit SHA pinning, offline/missing repo errors without sample fallback.
  - ZIP security edge cases: ZIP Slip traversal, symlinks, oversize upload/extracted payload, entry-count exhaustion, decompression bomb expansion ratio, secret file exclusion.
  - SSRF blocking on website analysis (private IPs, localhost, protocol downgrades, missing auth confirmation).
  - Analysis-to-workspace manifest continuity (exact hash parity, zero mutation of original snapshots, real unified diff verification).
  - Restart persistence across disk reloads, corruption quarantine behavior, caller isolation enforcement, concurrent write locking.
  - Approval token security: missing, wrong, expired, replayed, and cross-caller token rejections, plus hash-verified rollback file restoration.
  - `ExecutionProvider` honesty checks confirming zero fabricated TAP logs or unexecuted test pass counts, plus preservation of the exact 4-model allowlist and Firestore invariants.
- **Full Repository Verification Gates**: Run ESLint (code + Firestore rules), TypeScript strict check, complete test suite, production client + server builds, and validate CI workflow syntax and Firestore emulator configuration.
