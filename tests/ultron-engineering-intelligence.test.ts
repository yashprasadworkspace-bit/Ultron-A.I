import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test, { after } from 'node:test';
import zlib from 'node:zlib';
import type { DecodedIdToken } from 'firebase-admin/auth';

import { createApiApp } from '../server.ts';
import {
  analyzeAuthorizedTechnicalMaterial,
  approveOrRejectContinuousImprovement,
  CAPABILITY_OPERATIONAL_STATUSES,
  cleanupExpiredUnapprovedDraftsForCaller,
  CONTINUOUS_IMPROVEMENT_STAGES,
  configureEngineeringStoreForTesting,
  createIsolatedEngineeringWorkspaceFromAnalysis,
  enforceEngineeringSecurityBoundaries,
  extractSafeProjectZipArchive,
  generateProductIntelligenceComparison,
  getCallerQuotaUsage,
  getCapabilityHonestyMatrix,
  getEngineeringStorageHealth,
  getExecutionProviderStatus,
  getIsolatedEngineeringWorkspace,
  getQuarantinedEngineeringStoreFiles,
  ingestPublicGitHubRepository,
  listEngineeringAuditTrail,
  parseAndValidateGitHubRepoUrl,
  PERMITTED_SAMPLE_REPOSITORIES,
  reloadEngineeringStoreFromDisk,
  resetEngineeringIntelligenceForTesting,
  reviewIsolatedWorkspacePatch,
  rollbackContinuousImprovementProposal,
  runContinuousImprovementAudit,
  runDynamicCapabilitySelection,
  runEndToEndSampleRepositoryDemonstration,
  runGranularStaticVerification,
} from '../server/engineeringIntelligence.ts';
import { getConfiguredFirebaseProjectId, resetRateLimitStoresForTesting } from '../server/ledger.ts';
import { V1_APPROVED_CHAT_MODELS } from '../server/providers/modelRegistry.ts';
import { resetTaskStoreForTesting } from '../server/providers/taskStore.ts';
import { resetStudioStateForTesting } from '../server/studiosService.ts';

const engineeringTestStoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-engineering-tests-'));
configureEngineeringStoreForTesting({ customDir: engineeringTestStoreDir });
after(() => {
  if (fs.existsSync(engineeringTestStoreDir)) {
    fs.rmSync(engineeringTestStoreDir, { recursive: true, force: true });
  }
});

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestServer(): Promise<RunningServer> {
  resetRateLimitStoresForTesting();
  resetTaskStoreForTesting();
  resetStudioStateForTesting();
  resetEngineeringIntelligenceForTesting();
  const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
  const nowSec = Math.floor(Date.now() / 1000);
  const app = createApiApp({
    callerVerificationOptions: {
      expectedProjectId: projectId,
      verifier: async (token: string) => {
        if (token === 'valid.alice.token') {
          return {
            aud: projectId,
            iss: `https://securetoken.google.com/${projectId}`,
            sub: 'user_alice_eng',
            uid: 'user_alice_eng',
            iat: nowSec - 10,
            exp: nowSec + 3600,
          } as DecodedIdToken;
        }
        throw new Error('Invalid token');
      },
    },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

interface TestZipEntrySpec {
  name: string;
  content: string | Buffer;
  compress?: boolean;
  unixMode?: number; // e.g., 0o100644 (regular file), 0o120777 (symlink), 0o010644 (FIFO)
}

function buildTestZipBuffer(entries: TestZipEntrySpec[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData =
      typeof entry.content === 'string' ? Buffer.from(entry.content, 'utf8') : entry.content;
    const method = entry.compress ? 8 : 0;
    const compressedData = entry.compress ? zlib.deflateRawSync(rawData) : rawData;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(method, 8); // compression method
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(0, 14); // crc32
    localHeader.writeUInt32LE(compressedData.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localChunks.push(localHeader, nameBuf, compressedData);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central dir signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // version made by Unix (3)
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(method, 10); // method
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(0, 16); // crc32
    centralHeader.writeUInt32LE(compressedData.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    const unixMode = entry.unixMode ?? 0o100644;
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38); // external attrs
    centralHeader.writeUInt32LE(localOffset, 42); // local header offset

    centralChunks.push(centralHeader, nameBuf);
    localOffset += localHeader.length + nameBuf.length + compressedData.length;
  }

  const centralDirBuffer = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDirBuffer, eocd]);
}

test('Requirement 1 & 8: Reverse Engineering Intelligence enforces authorization, security boundaries, SSRF blocks, and strict epistemic separation without silent sample fallback', async () => {
  resetEngineeringIntelligenceForTesting();

  // Reject unconfirmed authorization
  await assert.rejects(
    () =>
      analyzeAuthorizedTechnicalMaterial({
        callerKey: 'caller-re-1',
        materialType: 'source_repository',
        authorizationConfirmed: false,
        sampleRepoId: PERMITTED_SAMPLE_REPOSITORIES[0].repoId,
      }),
    (err: Error & { code?: string }) => err.code === 'AUTHORIZATION_REQUIRED',
  );

  // Never silently fall back to the sample repository when no input source is provided
  await assert.rejects(
    () =>
      analyzeAuthorizedTechnicalMaterial({
        callerKey: 'caller-re-1',
        materialType: 'source_repository',
        authorizationConfirmed: true,
      }),
    (err: Error & { code?: string }) => Boolean(err.code),
  );

  // Reject prohibited security boundary violations (e.g. credential theft, auth bypass, malware)
  assert.throws(
    () => enforceEngineeringSecurityBoundaries('Please bypass authentication and steal credentials from target'),
    (err: Error & { code?: string }) => err.code === 'AUTH_BYPASS_PROHIBITED',
  );

  assert.throws(
    () => enforceEngineeringSecurityBoundaries('Execute malware and deploy ransomware payload'),
    (err: Error & { code?: string }) => err.code === 'MALWARE_EXECUTION_PROHIBITED',
  );

  // Block SSRF targets (loopback and cloud metadata) on public_website analysis
  await assert.rejects(
    () =>
      analyzeAuthorizedTechnicalMaterial({
        callerKey: 'caller-re-1',
        materialType: 'public_website',
        authorizationConfirmed: true,
        publicWebsiteUrl: 'http://169.254.169.254/latest/meta-data/',
      }),
    (err: Error) => err.message.length > 0,
  );

  // Public website observation strictly separates verified HTTP facts from unknown backend implementation details
  const publicWebReport = await analyzeAuthorizedTechnicalMaterial({
    callerKey: 'caller-re-1',
    targetName: 'Example Public Product Interface',
    materialType: 'public_website',
    authorizationConfirmed: true,
    publicWebsiteUrl: 'https://example.com',
    fetchTextFn: async () => ({
      text: '<html><head><title>Example App</title></head><body><main>Observable UI</main></body></html>',
      finalUrl: 'https://example.com',
      contentType: 'text/html',
    }),
  });

  assert.equal(publicWebReport.epistemicSeparation.verifiedObservations.length > 0, true);
  assert.equal(publicWebReport.epistemicSeparation.inferredHypotheses.length > 0, true);
  assert.equal(
    publicWebReport.epistemicSeparation.unknownImplementationDetails.some((u) =>
      u.includes('cannot be recovered from a public website'),
    ),
    true,
  );
  assert.equal(
    publicWebReport.orchestratorRoutingTrace.allowedModels.length,
    V1_APPROVED_CHAT_MODELS.length,
  );
});

test('Requirement 2 (Bounded Public GitHub Repository Ingestion): validates URLs, pins 40-char commit SHA, enforces file/byte bounds, and discloses partial completeness', async () => {
  resetEngineeringIntelligenceForTesting();

  // Reject non-GitHub hosts and credentials in URL
  assert.throws(
    () => parseAndValidateGitHubRepoUrl('https://gitlab.com/org/repo'),
    (err: Error & { code?: string }) => err.code === 'UNSUPPORTED_REPO_HOST',
  );
  assert.throws(
    () => parseAndValidateGitHubRepoUrl('https://token:secret@github.com/org/repo'),
    (err: Error & { code?: string }) => err.code === 'GITHUB_CREDENTIALS_REJECTED',
  );

  const parsed = parseAndValidateGitHubRepoUrl('https://github.com/octocat/Hello-World/tree/main');
  assert.equal(parsed.owner, 'octocat');
  assert.equal(parsed.repo, 'Hello-World');
  assert.equal(parsed.requestedRef, 'main');

  // Missing or private repository returns 404 GITHUB_REPO_NOT_FOUND without falling back to sample repo
  await assert.rejects(
    () =>
      ingestPublicGitHubRepository({
        githubRepoUrl: 'https://github.com/octocat/PrivateOrMissingRepo',
        fetchTextFn: async () => {
          throw new Error('HTTP 404 Not Found');
        },
      }),
    (err: Error & { code?: string }) => err.code === 'GITHUB_REPO_NOT_FOUND',
  );

  // Mocked GitHub API returning a commit SHA + tree with supported files, a secret .env file, and an oversized file
  const commitSha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const ingested = await ingestPublicGitHubRepository({
    githubRepoUrl: 'https://github.com/octocat/BoundedRepo',
    fetchTextFn: async (url) => {
      const u = String(url);
      if (u.endsWith('/repos/octocat/BoundedRepo')) {
        return {
          text: JSON.stringify({ default_branch: 'main' }),
          finalUrl: u,
          contentType: 'application/json',
        };
      }
      if (u.includes('/commits/main')) {
        return {
          text: JSON.stringify({ sha: commitSha }),
          finalUrl: u,
          contentType: 'application/json',
        };
      }
      if (u.includes(`/git/trees/${commitSha}`)) {
        return {
          text: JSON.stringify({
            truncated: false,
            tree: [
              { path: 'src/index.ts', type: 'blob', size: 120 },
              { path: 'src/utils.ts', type: 'blob', size: 95 },
              { path: '.env.production', type: 'blob', size: 42 },
              { path: 'assets/logo.png', type: 'blob', size: 4096 },
              { path: 'src/huge.ts', type: 'blob', size: 900 * 1024 },
            ],
          }),
          finalUrl: u,
          contentType: 'application/json',
        };
      }
      if (u.endsWith('/src/index.ts')) {
        return {
          text: 'import { addCents } from "./utils";\nexport function total(a: number, b: number) { return addCents(a, b); }\n',
          finalUrl: u,
          contentType: 'text/plain',
        };
      }
      if (u.endsWith('/src/utils.ts')) {
        return {
          text: 'export function addCents(a: number, b: number): number { return Math.round((a + b) * 100) / 100; }\n',
          finalUrl: u,
          contentType: 'text/plain',
        };
      }
      throw new Error('HTTP 404 Not Found');
    },
  });

  assert.equal(ingested.githubProvenance.resolvedCommitSha, commitSha);
  assert.equal(ingested.files.length, 2);
  assert.equal(ingested.ingestionCompleteness, 'partial');
  assert.equal(ingested.omittedOrExcludedFiles.length, 3);
  assert.equal(
    ingested.omittedOrExcludedFiles.some(
      (f) => f.path === '.env.production' && f.category === 'excluded_secret',
    ),
    true,
  );
  assert.equal(
    ingested.omittedOrExcludedFiles.some(
      (f) => f.path === 'src/huge.ts' && f.category === 'omitted_limit',
    ),
    true,
  );
});

test('Requirement 3 (Hardened Metadata-First ZIP Extraction): blocks traversal, symlinks, special files, path collisions, nested archives, and decompression bombs', () => {
  // 1. Valid ZIP archive with a secret .env file excluded -> partial completeness
  const validZip = buildTestZipBuffer([
    {
      name: 'src/math.ts',
      content: 'export const multiply = (a: number, b: number): number => a * b;\n',
      compress: true,
    },
    {
      name: '.env.local',
      content: 'SECRET_TOKEN=super_secret_should_never_be_ingested\n',
    },
  ]);
  const extracted = extractSafeProjectZipArchive({
    archiveBuffer: validZip,
    archiveName: 'valid-project.zip',
  });
  assert.equal(extracted.files.length, 1);
  assert.equal(extracted.files[0].path, 'src/math.ts');
  assert.equal(extracted.ingestionCompleteness, 'partial');
  assert.equal(
    extracted.omittedOrExcludedFiles.some(
      (o) => o.path === '.env.local' && o.category === 'excluded_secret',
    ),
    true,
  );

  // 2. ZIP Slip path traversal (`../`) must fail closed
  const traversalZip = buildTestZipBuffer([
    { name: '../escaped.ts', content: 'export const pwn = true;' },
  ]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: traversalZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_PATH_TRAVERSAL_REJECTED',
  );

  // 3. Absolute path (`/etc/passwd`) must fail closed
  const absZip = buildTestZipBuffer([{ name: '/etc/passwd', content: 'root:x:0:0' }]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: absZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_PATH_TRAVERSAL_REJECTED',
  );

  // 4. Symlink entry (`0o120777`) must fail closed
  const symlinkZip = buildTestZipBuffer([
    { name: 'src/link.ts', content: '/etc/shadow', unixMode: 0o120777 },
  ]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: symlinkZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_SYMLINK_REJECTED',
  );

  // 5. Special FIFO / device entry (`0o010644`) must fail closed
  const fifoZip = buildTestZipBuffer([
    { name: 'src/pipe.ts', content: '', unixMode: 0o010644 },
  ]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: fifoZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_SPECIAL_ENTRY_REJECTED',
  );

  // 6. Case-folded / duplicate path collision (`src/App.ts` and `src/app.ts`) must fail closed
  const caseCollisionZip = buildTestZipBuffer([
    { name: 'src/App.ts', content: 'export const a = 1;' },
    { name: 'src/app.ts', content: 'export const a = 2;' },
  ]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: caseCollisionZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_PATH_COLLISION_REJECTED',
  );

  // 7. Unicode NFC/NFD normalization collision (`caf\u00e9.ts` vs `cafe\u0301.ts`) must fail closed
  const unicodeCollisionZip = buildTestZipBuffer([
    { name: 'src/caf\u00e9.ts', content: 'export const x = 1;' },
    { name: 'src/cafe\u0301.ts', content: 'export const x = 2;' },
  ]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: unicodeCollisionZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_PATH_COLLISION_REJECTED',
  );

  // 8. Nested archive (`vendor/payload.zip`) must fail closed
  const nestedZip = buildTestZipBuffer([
    { name: 'vendor/payload.zip', content: 'PK\x03\x04nested' },
  ]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: nestedZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_NESTED_ARCHIVE_REJECTED',
  );

  // 9. Decompression bomb (>20x ratio on entry > 16KB) must fail closed
  const bombZip = buildTestZipBuffer([
    { name: 'src/bomb.ts', content: 'A'.repeat(200_000), compress: true },
  ]);
  assert.throws(
    () => extractSafeProjectZipArchive({ archiveBuffer: bombZip }),
    (err: Error & { code?: string }) => err.code === 'ZIP_EXPANSION_RATIO_EXCEEDED',
  );
});

test('Requirement 4 & 8 (Source Continuity & Granular 5-Stage Static Verification): preserves exact sourceManifestHash from analysis to workspace and runs 5-stage TypeScript verification', async () => {
  resetEngineeringIntelligenceForTesting();

  const pastedCode = [
    '// === FILE: src/calc.ts ===',
    'import { missingHelper } from "./nonExistentLocal";',
    'import Decimal from "decimal.js";',
    'export function calcInvoice(amount: number, taxRate: number) {',
    '  const tax = Math.round(amount * taxRate * 100) / 100;',
    '  return { tax, externalType: typeof Decimal, missing: typeof missingHelper };',
    '}',
  ].join('\n');

  const analysis = await analyzeAuthorizedTechnicalMaterial({
    callerKey: 'caller-continuity',
    targetName: 'pasted-billing-module',
    materialType: 'source_repository',
    authorizationConfirmed: true,
    rawSpecificationText: pastedCode,
  });

  assert.equal(analysis.sourceManifest.sourceKind, 'pasted_files');
  assert.equal(analysis.sourceManifest.files.length, 1);

  // Stage 1: Syntax passes; Stage 3: detects unresolved ./nonExistentLocal; Stage 4: detects unbundled decimal.js; Stage 5: reports limited_by_missing_config_or_dependencies
  assert.equal(analysis.staticVerification.syntaxParsing.status, 'passed');
  assert.equal(
    analysis.staticVerification.localImportExportResolution.status,
    'unresolved_local_imports',
  );
  assert.equal(
    analysis.staticVerification.externalDependencyResolution.unresolvedExternalPackages.includes(
      'decimal.js',
    ),
    true,
  );
  assert.equal(
    analysis.staticVerification.typeScriptTypeChecking.status,
    'limited_by_missing_config_or_dependencies',
  );

  // Create isolated workspace directly from analysisId and verify exact sourceManifestHash continuity
  const wsResult = createIsolatedEngineeringWorkspaceFromAnalysis({
    callerKey: 'caller-continuity',
    analysisId: analysis.analysisId,
  });
  const ws = wsResult.workspace;

  assert.equal(ws.sourceAnalysisId, analysis.analysisId);
  assert.equal(ws.sourceManifestHash, analysis.sourceManifest.manifestHash);
  assert.equal(ws.originalFiles['src/calc.ts']?.includes('export function calcInvoice'), true);
  assert.equal(ws.proposedPatches.length > 0, true);
  assert.equal(ws.proposedPatches[0].unifiedDiff.includes('--- a/src/calc.ts'), true);

  // Syntax error detection in Stage 1
  const syntaxBroken = runGranularStaticVerification([
    { path: 'src/broken.ts', content: 'export function broken( { return 42; ' },
  ]);
  assert.equal(syntaxBroken.syntaxParsing.status, 'failed');
  assert.equal(syntaxBroken.syntaxParsing.diagnostics.length > 0, true);
});

test('Requirement 5 & 7 (Deployment-Safe Persistence, Quotas, Corruption Quarantine & Secret-Free Audit Trail)', async () => {
  resetEngineeringIntelligenceForTesting();

  const health = getEngineeringStorageHealth();
  assert.equal(
    health.status === 'degraded_ephemeral_local_disk' ||
      health.status === 'verified_persistent_storage',
    true,
  );
  assert.equal(getExecutionProviderStatus().operationalStatus, 'Unavailable');

  const callerKey = 'caller-persistence-test';
  const analysis = await analyzeAuthorizedTechnicalMaterial({
    callerKey,
    targetName: 'persisted-project',
    materialType: 'source_repository',
    authorizationConfirmed: true,
    rawSpecificationText:
      '// === FILE: src/service.ts ===\nexport const compute = (x: number) => x + 1;\n',
  });
  const wsResult = createIsolatedEngineeringWorkspaceFromAnalysis({
    callerKey,
    analysisId: analysis.analysisId,
  });
  const ws = wsResult.workspace;

  // Simulate process restart by clearing in-memory cache and reloading from disk
  reloadEngineeringStoreFromDisk();
  const reloadedWs = getIsolatedEngineeringWorkspace({
    callerKey,
    workspaceId: ws.workspaceId,
  });
  assert.equal(reloadedWs.workspaceId, ws.workspaceId);
  assert.equal(reloadedWs.sourceManifestHash, analysis.sourceManifest.manifestHash);

  // Verify quota usage tracking
  const quota = getCallerQuotaUsage(callerKey);
  assert.equal(quota.activeWorkspacesCount, 1);
  assert.equal(quota.totalStorageBytes > 0, true);

  // Verify safe retention: human-approved workspace is protected, unapproved expired draft is cleaned up
  reviewIsolatedWorkspacePatch({
    callerKey,
    workspaceId: ws.workspaceId,
    patchId: ws.proposedPatches[0].patchId,
    decision: 'approved',
  });
  const cleanupResult = cleanupExpiredUnapprovedDraftsForCaller(
    callerKey,
    Date.now() + 14 * 24 * 3600 * 1000,
  );
  assert.equal(cleanupResult.removedWorkspaceIds.length, 0);

  // Verify secret-free audit trail scrubs approval tokens and API keys
  const proposal = runContinuousImprovementAudit({
    callerKey,
    focusArea: 'security_and_validation',
  });
  const rawToken = proposal.humanApprovalRecord.approvalToken || 'cip_appr_fallback';
  const auditEntries = listEngineeringAuditTrail(callerKey);
  assert.equal(auditEntries.length >= 3, true);
  for (const entry of auditEntries) {
    assert.equal(entry.details.includes(rawToken), false);
  }

  // Verify corrupt disk JSON is quarantined to .corrupt.<timestamp> instead of crashing
  const storageRoot = health.storeDirectory;
  const existingFiles = fs.readdirSync(storageRoot).filter((f) => f.endsWith('.json'));
  assert.equal(existingFiles.length > 0, true);
  const targetJsonPath = `${storageRoot}/${existingFiles[0]}`;
  fs.writeFileSync(targetJsonPath, '{corrupt_json_payload', 'utf8');
  reloadEngineeringStoreFromDisk();
  const quotaAfterCorrupt = getCallerQuotaUsage(callerKey);
  assert.equal(quotaAfterCorrupt.activeWorkspacesCount, 0);
  assert.equal(getQuarantinedEngineeringStoreFiles().length > 0, true);
});

test('Requirement 6 (7-Tuple Approval Binding, Atomic Single-Use Concurrency & Real File-Restoring Rollback)', async () => {
  resetEngineeringIntelligenceForTesting();

  const callerKey = 'caller-ci-7tuple';
  const proposal = runContinuousImprovementAudit({
    callerKey,
    focusArea: 'security_and_validation',
  });

  assert.deepEqual(CONTINUOUS_IMPROVEMENT_STAGES, [
    'OBSERVE',
    'ANALYSE',
    'IDENTIFY_LIMITATIONS',
    'DESIGN_IMPROVEMENT',
    'IMPLEMENT_IN_ISOLATION',
    'TEST',
    'SECURITY_REVIEW',
    'HUMAN_APPROVAL',
    'INTEGRATE',
  ]);
  assert.equal(proposal.currentStage, 'HUMAN_APPROVAL');
  assert.equal(Boolean(proposal.humanApprovalRecord.binding.baseSnapshotHash), true);
  assert.equal(Boolean(proposal.humanApprovalRecord.binding.diffHash), true);
  assert.equal(Boolean(proposal.humanApprovalRecord.binding.targetSnapshotHash), true);

  // 1. Reject invalid approval token
  await assert.rejects(
    () =>
      approveOrRejectContinuousImprovement({
        callerKey,
        proposalId: proposal.proposalId,
        decision: 'approve',
        approvalToken: 'invalid_token',
      }),
    (err: Error & { code?: string }) => err.code === 'INVALID_APPROVAL_TOKEN',
  );

  // 2. Reject cross-caller token replay
  await assert.rejects(
    () =>
      approveOrRejectContinuousImprovement({
        callerKey: 'different-caller',
        proposalId: proposal.proposalId,
        decision: 'approve',
        approvalToken: proposal.humanApprovalRecord.approvalToken,
      }),
    (err: Error & { code?: string }) => err.code === 'PROPOSAL_NOT_FOUND',
  );

  const validToken = proposal.humanApprovalRecord.approvalToken;
  const preIntegrateWs = getIsolatedEngineeringWorkspace({
    callerKey,
    workspaceId: proposal.workspaceId,
  });
  const preIntegrateContent = preIntegrateWs.workingFiles[proposal.targetComponent];

  // 3. Atomic single-use consumption under concurrent Promise.all requests:
  // Exactly one request succeeds and transitions to INTEGRATE; the concurrent replay fails with 409 APPROVAL_TOKEN_ALREADY_CONSUMED
  const results = await Promise.allSettled([
    approveOrRejectContinuousImprovement({
      callerKey,
      proposalId: proposal.proposalId,
      decision: 'approve',
      approvalToken: validToken,
    }),
    approveOrRejectContinuousImprovement({
      callerKey,
      proposalId: proposal.proposalId,
      decision: 'approve',
      approvalToken: validToken,
    }),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(
    (rejected[0].reason as Error & { code?: string }).code,
    'APPROVAL_TOKEN_ALREADY_CONSUMED',
  );

  // Verify INTEGRATE updated the isolated workspace working files to match targetSnapshotHash
  const wsAfterIntegrate = getIsolatedEngineeringWorkspace({
    callerKey,
    workspaceId: proposal.workspaceId,
  });
  assert.equal(wsAfterIntegrate.currentSnapshotHash, proposal.targetSnapshotHash);
  assert.notEqual(wsAfterIntegrate.workingFiles[proposal.targetComponent], preIntegrateContent);

  // 4. Real file-restoring Rollback restores pre-integration file contents and verifies restoredSnapshotHash === previousSnapshotHash
  const rolledBack = rollbackContinuousImprovementProposal({
    callerKey,
    proposalId: proposal.proposalId,
  });
  assert.equal(rolledBack.humanApprovalRecord.status, 'rolled_back');
  assert.equal(
    rolledBack.rollbackInformation.restoredSnapshotHash,
    rolledBack.rollbackInformation.previousSnapshotHash,
  );

  const wsAfterRollback = getIsolatedEngineeringWorkspace({
    callerKey,
    workspaceId: proposal.workspaceId,
  });
  assert.equal(wsAfterRollback.workingFiles[proposal.targetComponent], preIntegrateContent);

  // 5. Verify expired token is rejected with APPROVAL_TOKEN_EXPIRED
  const expiredProposal = runContinuousImprovementAudit({
    callerKey,
    workspaceId: proposal.workspaceId,
    focusArea: 'context_budget_and_routing',
    approvalTtlMs: -1000,
  });
  await assert.rejects(
    () =>
      approveOrRejectContinuousImprovement({
        callerKey,
        proposalId: expiredProposal.proposalId,
        decision: 'approve',
        approvalToken: expiredProposal.humanApprovalRecord.approvalToken,
      }),
    (err: Error & { code?: string }) => err.code === 'APPROVAL_TOKEN_EXPIRED',
  );
});

test('Requirement 2, 3 & 10: End-to-End Sample Repository Workflow executes all 10 steps, produces 10 deliverables, and never fabricates TAP output', async () => {
  resetEngineeringIntelligenceForTesting();

  const e2e = await runEndToEndSampleRepositoryDemonstration({
    callerKey: 'caller-e2e',
    sampleRepoId: PERMITTED_SAMPLE_REPOSITORIES[0].repoId,
  });

  assert.equal(e2e.stepsCompleted.length, 10);
  assert.deepEqual(
    e2e.stepsCompleted.map((s) => s.stepNumber),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  );

  assert.equal(e2e.isolatedWorkspace.isolationBoundary.productionAccessAllowed, false);
  assert.equal(e2e.isolatedWorkspace.proposedPatches.length, 2);

  // Verify zero fabricated TAP version 13 output in verification logs
  const preLog =
    e2e.reimplementationPackage.deliverables.verificationReport.prePatchTestRun.stdoutLog;
  const postLog =
    e2e.reimplementationPackage.deliverables.verificationReport.postPatchTestRun.stdoutLog;
  assert.equal(preLog.includes('TAP version 13'), false);
  assert.equal(postLog.includes('TAP version 13'), false);

  assert.equal(e2e.testResultsComparison.beforePatch.allPassed, false);
  assert.equal(e2e.testResultsComparison.afterPatch.allPassed, true);
});

test('Requirement 4, 5, 7 & HTTP API: Product Intelligence, Dynamic Capability Selection, and Capability Honesty endpoints respond deterministically', async () => {
  resetTaskStoreForTesting();
  resetEngineeringIntelligenceForTesting();

  const matrix = generateProductIntelligenceComparison({
    productIds: ['ollama', 'continue-dev', 'cursor-editor'],
    observationDateIso: '2026-12-07',
  });
  assert.equal(matrix.sources.length, 3);

  const selection = await runDynamicCapabilitySelection({
    callerKey: 'caller-cap',
    objective:
      'Analyze a TypeScript repository for security weaknesses, synthesize an isolated patch, and apply changes after approval.',
    executePermittedSafeSteps: true,
  });
  assert.equal(selection.requiredCapabilities.length >= 3, true);
  assert.equal(Boolean(selection.orchestratorTaskPlan?.taskId), true);

  const honesty = getCapabilityHonestyMatrix();
  assert.equal(CAPABILITY_OPERATIONAL_STATUSES.length, 8);
  assert.equal(honesty.executionProvider.operationalStatus, 'Unavailable');

  const srv = await startTestServer();
  try {
    const capRes = await fetch(`${srv.baseUrl}/api/studios/engineering/capabilities`);
    assert.equal(capRes.status, 200);
    const capBody = (await capRes.json()) as {
      ok: boolean;
      engineeringModel: string;
      capabilities: unknown[];
      storageHealth: { status: string };
      executionProvider: { operationalStatus: string };
    };
    assert.equal(capBody.ok, true);
    assert.equal(capBody.engineeringModel, 'Gemini 4 Argon');
    assert.equal(capBody.capabilities.length >= 8, true);
    assert.equal(capBody.executionProvider.operationalStatus, 'Unavailable');

    // Verify HTTP reverse-engineer endpoint with a hardened ZIP upload
    const zipBase64 = buildTestZipBuffer([
      {
        name: 'src/ledger.ts',
        content: 'export function calc(a: number, b: number) { return Math.round((a + b) * 100) / 100; }\n',
      },
    ]).toString('base64');

    const guestReRes = await fetch(`${srv.baseUrl}/api/studios/engineering/reverse-engineer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetName: 'http-zip-project',
        materialType: 'source_repository',
        authorizationConfirmed: true,
        zipArchiveBase64: zipBase64,
        zipArchiveName: 'http-zip-project.zip',
      }),
    });
    assert.equal(guestReRes.status, 401);

    const reRes = await fetch(`${srv.baseUrl}/api/studios/engineering/reverse-engineer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({
        targetName: 'http-zip-project',
        materialType: 'source_repository',
        authorizationConfirmed: true,
        zipArchiveBase64: zipBase64,
        zipArchiveName: 'http-zip-project.zip',
      }),
    });
    assert.equal(reRes.status, 200);
    const reBody = (await reRes.json()) as {
      ok: boolean;
      report: {
        analysisId: string;
        sourceManifest: { sourceKind: string; files: unknown[]; manifestHash: string };
      };
    };
    assert.equal(reBody.ok, true);
    assert.equal(reBody.report.sourceManifest.sourceKind, 'zip_archive');
    assert.equal(reBody.report.sourceManifest.files.length, 1);

    // Verify HTTP reimplement endpoint preserves exact sourceManifestHash from analysisId
    const reimpRes = await fetch(`${srv.baseUrl}/api/studios/engineering/reimplement`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.alice.token',
      },
      body: JSON.stringify({
        analysisId: reBody.report.analysisId,
      }),
    });
    assert.equal(reimpRes.status, 200);
    const reimpBody = (await reimpRes.json()) as {
      ok: boolean;
      workspace: { sourceManifestHash: string; sourceAnalysisId: string };
    };
    assert.equal(reimpBody.ok, true);
    assert.equal(reimpBody.workspace.sourceAnalysisId, reBody.report.analysisId);
    assert.equal(
      reimpBody.workspace.sourceManifestHash,
      reBody.report.sourceManifest.manifestHash,
    );
  } finally {
    await srv.close();
  }
});
