import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';

import { createApiApp } from '../server.ts';
import { getConfiguredFirebaseProjectId, resetRateLimitStoresForTesting } from '../server/ledger.ts';
import { saveMediaBuffer } from '../server/mediaStore.ts';
import { V1_APPROVED_CHAT_MODELS } from '../server/providers/modelRegistry.ts';
import {
  IntelligenceOrchestrator,
  decomposePromptIntoTaskSteps,
} from '../server/providers/orchestrator.ts';
import {
  EXECUTABLE_V1_CAPABILITIES,
  TaskAccessDeniedError,
  TaskPersistenceError,
  TaskValidationError,
  confirmConsequentialStepExecution,
  configureTaskStoreDirForTesting,
  generateTaskPlan,
  getTaskPlan,
  isCapabilityExecutableInV1,
  issueApprovalTicket,
  modifyTaskPlan,
  reconcileUnknownOutcome,
  recordConsequentialStepDispatch,
  reloadTaskStoreFromDisk,
  resetTaskStoreForTesting,
  setStepUnknownOutcome,
  validateTaskDependencies,
} from '../server/providers/taskStore.ts';
import {
  UrlFetchError,
  isLikelyBinaryPayload,
  safeFetchText,
} from '../server/urlSafety.ts';
import {
  fetchThreadTaskPlans,
  mergeHydratedTaskPlans,
} from '../src/lib/debateSse.ts';
import type { TaskPlanUI } from '../src/types/ultron.ts';

function createTempCheckpointDir(prefix = 'ultron-v1-repair-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setupCleanTempStore(tempDir: string): void {
  configureTaskStoreDirForTesting(tempDir);
  resetTaskStoreForTesting();
}

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestApiServer(): Promise<RunningServer> {
  const projectId = getConfiguredFirebaseProjectId() || 'test-firebase-project';
  const nowSec = Math.floor(Date.now() / 1000);

  const mockVerifier = async (token: string): Promise<DecodedIdToken> => {
    if (token === 'valid.alice.token') {
      return {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'user_alice_v1',
        uid: 'user_alice_v1',
        iat: nowSec - 10,
        exp: nowSec + 3600,
        auth_time: nowSec - 10,
        firebase: { identities: {}, sign_in_provider: 'google.com' },
      } as DecodedIdToken;
    }
    if (token === 'valid.bob.token') {
      return {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'user_bob_v1',
        uid: 'user_bob_v1',
        iat: nowSec - 10,
        exp: nowSec + 3600,
        auth_time: nowSec - 10,
        firebase: { identities: {}, sign_in_provider: 'google.com' },
      } as DecodedIdToken;
    }
    throw new Error('Invalid Firebase ID token');
  };

  const app = createApiApp({
    callerVerificationOptions: {
      expectedProjectId: projectId,
      verifier: mockVerifier,
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

test('V1 Release-Blocker Repair Regression Suite', async (t) => {
  t.beforeEach(() => {
    resetRateLimitStoresForTesting();
  });

  await t.test('1. Task Modification API Contract: stepUpdates succeeds, legacy flat payload & unknown/immutable steps fail strictly', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);
    const srv = await startTestApiServer();
    try {
      const aliceHeaders = {
        Authorization: 'Bearer valid.alice.token',
        'Content-Type': 'application/json',
      };

      // Create plan via HTTP (autoExecute: false so steps stay pending for modification testing)
      const createRes = await fetch(`${srv.baseUrl}/api/tasks/plan`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_modify_contract',
          goal: 'Original analysis goal',
          autoExecute: false,
          steps: [
            { title: 'Step A', description: 'Read notes', actionType: 'read' },
            { title: 'Step B', description: 'Analyze metrics', actionType: 'analyze' },
          ],
        }),
      });
      if (createRes.status !== 200) {
        console.error('CREATE RES ERROR:', await createRes.text());
      }
      assert.equal(createRes.status, 200);
      const created = (await createRes.json()) as {
        taskPlan: { taskId: string; planVersion: number; steps: Array<{ id: string }> };
      };
      const taskId = created.taskPlan.taskId;
      const stepAId = created.taskPlan.steps[0]!.id;
      const stepBId = created.taskPlan.steps[1]!.id;

      // Legacy flat payload without stepUpdates must be rejected with 400
      const flatRes = await fetch(`${srv.baseUrl}/api/tasks/${taskId}/modify`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_modify_contract',
          stepId: stepAId,
          title: 'Flat payload attempt',
        }),
      });
      assert.equal(flatRes.status, 400);

      // Empty stepUpdates without goal must be rejected with 400
      const emptyRes = await fetch(`${srv.baseUrl}/api/tasks/${taskId}/modify`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_modify_contract',
          stepUpdates: [],
        }),
      });
      assert.equal(emptyRes.status, 400);

      // Unknown stepId must return 404 (never silently ignored)
      const unknownStepRes = await fetch(`${srv.baseUrl}/api/tasks/${taskId}/modify`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_modify_contract',
          stepUpdates: [{ stepId: 'step_nonexistent', title: 'Ghost step' }],
        }),
      });
      assert.equal(unknownStepRes.status, 404);

      // Valid canonical stepUpdates payload succeeds, bumps planVersion, and reclassifies risk
      const validModRes = await fetch(`${srv.baseUrl}/api/tasks/${taskId}/modify`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_modify_contract',
          stepUpdates: [
            {
              stepId: stepBId,
              title: 'Overwrite production config',
              description: 'Write modified config directly to storage',
              params: { target: 'prod.json' },
            },
          ],
        }),
      });
      assert.equal(validModRes.status, 200);
      const modified = (await validModRes.json()) as {
        taskPlan: { planVersion: number; steps: Array<{ id: string; title: string; risk: string }> };
      };
      assert.equal(modified.taskPlan.planVersion, created.taskPlan.planVersion + 1);
      const updatedStepB = modified.taskPlan.steps.find((s) => s.id === stepBId);
      assert.equal(updatedStepB?.title, 'Overwrite production config');
      assert.equal(updatedStepB?.risk, 'consequential');

      // Modifying a completed step must fail with 409 STEP_IMMUTABLE
      const stored = getTaskPlan(taskId, 'thread_modify_contract', 'uid:user_alice_v1');
      assert.ok(stored);
      stored.steps[0]!.status = 'completed';
      assert.throws(
        () =>
          modifyTaskPlan(
            taskId,
            {
              stepUpdates: [{ stepId: stepAId, title: 'Mutate completed step' }],
            },
            { callerKey: 'uid:user_alice_v1', threadId: 'thread_modify_contract' },
          ),
        (err: unknown) =>
          err instanceof TaskValidationError && err.code === 'STEP_IMMUTABLE' && err.httpStatus === 409,
      );
    } finally {
      await srv.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('2. Frontend Task Plan Hydration: fetches caller-scoped persisted plans & preserves newer SSE state monotonically', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);
    const srv = await startTestApiServer();
    try {
      const aliceHeaders = { Authorization: 'Bearer valid.alice.token' };
      const bobHeaders = { Authorization: 'Bearer valid.bob.token' };

      // Persist a task plan for Alice in thread_hydrate_1
      const plan = generateTaskPlan(
        'thread_hydrate_1',
        'Hydration verification plan',
        [{ title: 'Inspect architecture', description: 'Read codebase structure', actionType: 'analyze' }],
        { callerKey: 'uid:user_alice_v1' },
      );

      // Hydrate via real HTTP endpoint using frontend helper
      const alicePlans = await fetchThreadTaskPlans({
        threadId: 'thread_hydrate_1',
        headers: aliceHeaders,
        baseUrl: srv.baseUrl,
      });
      assert.equal(alicePlans.length, 1);
      assert.equal(alicePlans[0]!.taskId, plan.taskId);
      assert.equal(alicePlans[0]!.goal, 'Hydration verification plan');

      // Bob must receive zero plans for Alice's thread
      const bobPlans = await fetchThreadTaskPlans({
        threadId: 'thread_hydrate_1',
        headers: bobHeaders,
        baseUrl: srv.baseUrl,
      });
      assert.equal(bobPlans.length, 0);

      // Monotonic merge must NOT overwrite a newer in-memory SSE snapshot with a stale hydrated version
      const liveNewerPlan: TaskPlanUI = {
        ...alicePlans[0]!,
        planVersion: (alicePlans[0]!.planVersion ?? 1) + 2,
        status: 'completed',
        updatedAt: Date.now() + 5000,
      };
      const foreignThreadPlan: TaskPlanUI = {
        ...alicePlans[0]!,
        taskId: 'task_other_thread',
        threadId: 'thread_other',
      };
      const merged = mergeHydratedTaskPlans(
        {
          [liveNewerPlan.taskId]: liveNewerPlan,
          [foreignThreadPlan.taskId]: foreignThreadPlan,
        },
        alicePlans,
        'thread_hydrate_1',
      );
      assert.equal(merged[liveNewerPlan.taskId]?.status, 'completed');
      assert.equal(merged[liveNewerPlan.taskId]?.planVersion, liveNewerPlan.planVersion);
      assert.equal(
        merged['task_other_thread'],
        undefined,
        'Plans from other threads must not leak into target thread',
      );
    } finally {
      await srv.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('3. Dependency Validation & DAG Execution Ordering: rejects cycles/missing/self/duplicates, executes in topological order, blocks on failed deps', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);
    try {
      // Missing dependency rejected
      assert.throws(
        () => validateTaskDependencies([{ id: 's1', dependsOn: ['s_missing'] }]),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'MISSING_DEPENDENCY',
      );

      // Self-dependency rejected
      assert.throws(
        () => validateTaskDependencies([{ id: 's1', dependsOn: ['s1'] }]),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'SELF_DEPENDENCY',
      );

      // Duplicate dependency rejected
      assert.throws(
        () =>
          validateTaskDependencies([
            { id: 's1' },
            { id: 's2', dependsOn: ['s1', 's1'] },
          ]),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'DUPLICATE_DEPENDENCY',
      );

      // Transitive cycle rejected
      assert.throws(
        () =>
          validateTaskDependencies([
            { id: 's1', dependsOn: ['s3'] },
            { id: 's2', dependsOn: ['s1'] },
            { id: 's3', dependsOn: ['s2'] },
          ]),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'CYCLIC_DEPENDENCY',
      );

      // decomposePromptIntoTaskSteps generates valid positional dependencies that resolve to generated step IDs
      const rawSteps = decomposePromptIntoTaskSteps(
        '1. Research benchmarks\n2. Analyze latency tradeoffs\n3. Draft report',
      );
      const decomposedPlan = generateTaskPlan('thread_dag_1', 'Benchmark study', rawSteps, {
        callerKey: 'user:alice',
      });
      assert.equal(decomposedPlan.steps.length, 3);
      assert.deepEqual(decomposedPlan.steps[1]!.dependsOn, [decomposedPlan.steps[0]!.id]);
      assert.deepEqual(decomposedPlan.steps[2]!.dependsOn, [decomposedPlan.steps[1]!.id]);

      // Reverse-ordered valid DAG executes prerequisites first
      const reverseDagPlan = generateTaskPlan(
        'thread_dag_2',
        'Reverse array DAG',
        [
          {
            id: 'step_final',
            title: 'Final synthesis',
            description: 'Synthesize findings',
            actionType: 'analyze',
            dependsOn: ['step_first'],
          },
          {
            id: 'step_first',
            title: 'Initial gathering',
            description: 'Read source data',
            actionType: 'read',
          },
        ],
        { callerKey: 'user:alice' },
      );

      const orchestrator = new IntelligenceOrchestrator();
      const executionOrder: string[] = [];
      const completedPlan = await orchestrator.executeTaskPlanBatch({
        taskId: reverseDagPlan.taskId,
        callerKey: 'user:alice',
        threadId: 'thread_dag_2',
        stepExecutor: async (step) => {
          executionOrder.push(step.id);
          return `Done ${step.id}`;
        },
      });
      assert.equal(completedPlan.status, 'completed');
      assert.deepEqual(executionOrder, ['step_first', 'step_final']);

      // Failed prerequisite prevents dependent step from running and produces truthful failure report
      const blockedDagPlan = generateTaskPlan(
        'thread_dag_3',
        'Failing upstream DAG',
        [
          { id: 'step_upstream', title: 'Upstream read', description: 'Read source', actionType: 'read' },
          {
            id: 'step_downstream',
            title: 'Downstream analysis',
            description: 'Analyze upstream output',
            actionType: 'analyze',
            dependsOn: ['step_upstream'],
          },
        ],
        { callerKey: 'user:alice' },
      );
      const downstreamExecuted: string[] = [];
      const failedPlan = await orchestrator.executeTaskPlanBatch({
        taskId: blockedDagPlan.taskId,
        callerKey: 'user:alice',
        threadId: 'thread_dag_3',
        stepExecutor: async (step) => {
          if (step.id === 'step_upstream') {
            throw new Error('Upstream data source unreachable');
          }
          downstreamExecuted.push(step.id);
          return 'should never run';
        },
      });
      assert.equal(failedPlan.status, 'failed');
      assert.deepEqual(downstreamExecuted, []);
      assert.equal(failedPlan.steps[0]!.status, 'failed');
      assert.equal(failedPlan.steps[1]!.status, 'pending');
      assert.ok(failedPlan.completionReport);
      assert.ok(
        failedPlan.completionReport!.remainingWork.some((item) => item.includes('Downstream analysis')),
      );

      // Approving a consequential step whose prerequisite is not completed must fail with 409 DEPENDENCY_NOT_SATISFIED
      const gatedDepPlan = generateTaskPlan(
        'thread_dag_4',
        'Gated dependent consequential step',
        [
          { id: 'step_prep', title: 'Prep read', description: 'Read data', actionType: 'read' },
          {
            id: 'step_apply',
            title: 'Apply change',
            description: 'Write change',
            actionType: 'write',
            dependsOn: ['step_prep'],
          },
        ],
        { callerKey: 'user:alice' },
      );
      const ticket = issueApprovalTicket(gatedDepPlan.taskId, 'step_apply', 'write', undefined, {
        callerKey: 'user:alice',
        threadId: 'thread_dag_4',
      });
      await assert.rejects(
        () =>
          orchestrator.approveAndExecuteTaskStep({
            taskId: gatedDepPlan.taskId,
            stepId: 'step_apply',
            approvalToken: ticket.approvalToken,
            callerKey: 'user:alice',
            threadId: 'thread_dag_4',
            stepExecutor: async () => 'applied',
          }),
        (err: unknown) =>
          err instanceof TaskValidationError &&
          err.code === 'DEPENDENCY_NOT_SATISFIED' &&
          err.httpStatus === 409,
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('4. Real V1 Capability Execution: unexecutable side-effect steps never fake LLM success; document_analysis requires real document context', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);
    const srv = await startTestApiServer();
    try {
      assert.equal(isCapabilityExecutableInV1('grounded_search'), true);
      assert.equal(isCapabilityExecutableInV1('code_synthesis'), true);
      assert.equal(isCapabilityExecutableInV1('document_analysis'), true);
      assert.equal(isCapabilityExecutableInV1('reasoning_synthesis'), true);
      assert.equal(isCapabilityExecutableInV1('canvas_generation'), true);
      assert.equal(isCapabilityExecutableInV1('study_pack_generation'), true);
      assert.equal(EXECUTABLE_V1_CAPABILITIES.size, 6);

      assert.equal(isCapabilityExecutableInV1('data_write'), false);
      assert.equal(isCapabilityExecutableInV1('data_delete'), false);
      assert.equal(isCapabilityExecutableInV1('external_communication'), false);
      assert.equal(isCapabilityExecutableInV1('unsupported_external'), false);

      const orchestrator = new IntelligenceOrchestrator();

      // document_analysis without any attachment/document text fails truthfully with MISSING_DOCUMENT_CONTEXT
      const docPlan = generateTaskPlan(
        'thread_cap_doc',
        'Analyze attached contract',
        [
          {
            title: 'Extract obligations',
            description: 'Analyze uploaded PDF contract',
            actionType: 'document_analysis',
          },
        ],
        { callerKey: 'uid:user_alice_v1' },
      );
      const failedDocPlan = await orchestrator.executeTaskPlanBatch({
        taskId: docPlan.taskId,
        callerKey: 'uid:user_alice_v1',
        threadId: 'thread_cap_doc',
      });
      assert.equal(failedDocPlan.status, 'failed');
      assert.equal(failedDocPlan.steps[0]!.status, 'failed');
      assert.match(failedDocPlan.steps[0]!.error || '', /without attached or provided document content/i);

      // Unexecutable external/write capability must NOT pause for fake approval and must NOT execute via LLM
      const unsupportedPlan = generateTaskPlan(
        'thread_cap_unsupported',
        'Send external webhook notification',
        [
          {
            title: 'Send webhook',
            description: 'Send alert to external webhook',
            actionType: 'send',
            params: { url: 'https://hooks.example.com' },
          },
        ],
        { callerKey: 'uid:user_alice_v1' },
      );
      assert.equal(unsupportedPlan.steps[0]!.executable, false);

      const ranUnsupported = await orchestrator.executeTaskPlanBatch({
        taskId: unsupportedPlan.taskId,
        callerKey: 'uid:user_alice_v1',
        threadId: 'thread_cap_unsupported',
      });
      assert.equal(ranUnsupported.status, 'failed');
      assert.equal(ranUnsupported.steps[0]!.status, 'failed');
      assert.equal(ranUnsupported.steps[0]!.approvalToken, undefined);
      assert.equal(ranUnsupported.steps[0]!.executionReceipt, undefined);
      assert.match(
        ranUnsupported.steps[0]!.error || '',
        /Unsupported capability.*ULTRON V1 cannot directly execute/i,
      );

      // Refresh-approval HTTP endpoint must reject unsupported capability with 422 UNSUPPORTED_CAPABILITY
      const freshUnsupported = generateTaskPlan(
        'thread_cap_http',
        'Delete remote records',
        [{ title: 'Delete records', description: 'Delete external DB records', actionType: 'delete' }],
        { callerKey: 'uid:user_alice_v1' },
      );
      const refreshRes = await fetch(
        `${srv.baseUrl}/api/tasks/${freshUnsupported.taskId}/refresh-approval`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid.alice.token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            threadId: 'thread_cap_http',
            stepId: freshUnsupported.steps[0]!.id,
          }),
        },
      );
      assert.equal(refreshRes.status, 422);
      const refreshBody = (await refreshRes.json()) as { code?: string };
      assert.equal(refreshBody.code, 'UNSUPPORTED_CAPABILITY');
    } finally {
      await srv.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('5. Consequential Execution Ledger: blocks concurrent dispatch, enforces exact attemptId/caller/status confirmation', () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);
    try {
      const plan = generateTaskPlan(
        'thread_ledger_1',
        'Ledger integrity check',
        [{ title: 'Write record', description: 'Write audit record', actionType: 'write', params: { id: 42 } }],
        { callerKey: 'user:alice' },
      );
      const step = plan.steps[0]!;
      const attempt1 = recordConsequentialStepDispatch(plan.taskId, step.id, {
        callerKey: 'user:alice',
        threadId: 'thread_ledger_1',
      });
      assert.ok(attempt1.startsWith('att_'));

      // Concurrent second dispatch while first is still dispatched must throw 409 CONCURRENT_CONSEQUENTIAL_DISPATCH
      assert.throws(
        () =>
          recordConsequentialStepDispatch(plan.taskId, step.id, {
            callerKey: 'user:alice',
            threadId: 'thread_ledger_1',
          }),
        (err: unknown) =>
          err instanceof TaskValidationError &&
          err.code === 'CONCURRENT_CONSEQUENTIAL_DISPATCH' &&
          err.httpStatus === 409,
      );

      // Wrong attemptId must fail with 409 INVALID_EXECUTION_CONFIRMATION
      assert.throws(
        () =>
          confirmConsequentialStepExecution(plan.taskId, step.id, 'att_forged_999', 'done', {
            callerKey: 'user:alice',
            threadId: 'thread_ledger_1',
          }),
        (err: unknown) =>
          err instanceof TaskValidationError && err.code === 'INVALID_EXECUTION_CONFIRMATION',
      );

      // Wrong callerKey must fail with TaskAccessDeniedError (403)
      assert.throws(
        () =>
          confirmConsequentialStepExecution(plan.taskId, step.id, attempt1, 'done', {
            callerKey: 'user:bob',
            threadId: 'thread_ledger_1',
          }),
        (err: unknown) => err instanceof TaskAccessDeniedError && err.httpStatus === 403,
      );

      // Non-running status must fail confirmation
      const stored = getTaskPlan(plan.taskId, 'thread_ledger_1', 'user:alice')!;
      stored.steps[0]!.status = 'paused';
      assert.throws(
        () =>
          confirmConsequentialStepExecution(plan.taskId, step.id, attempt1, 'done', {
            callerKey: 'user:alice',
            threadId: 'thread_ledger_1',
          }),
        (err: unknown) =>
          err instanceof TaskValidationError &&
          err.code === 'INVALID_EXECUTION_CONFIRMATION' &&
          err.httpStatus === 409,
      );

      // Restore running state: exact attempt + caller succeeds and issues rcpt_*
      stored.steps[0]!.status = 'running';
      const receipt = confirmConsequentialStepExecution(
        plan.taskId,
        step.id,
        attempt1,
        'Applied cleanly',
        { callerKey: 'user:alice', threadId: 'thread_ledger_1' },
      );
      assert.ok(receipt.startsWith('rcpt_'));
      assert.equal(stored.steps[0]!.status, 'completed');

      // Dispatching again after confirmation is blocked
      assert.throws(
        () =>
          recordConsequentialStepDispatch(plan.taskId, step.id, {
            callerKey: 'user:alice',
            threadId: 'thread_ledger_1',
          }),
        (err: unknown) =>
          err instanceof TaskValidationError && err.code === 'DUPLICATE_CONSEQUENTIAL_EXECUTION',
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('6. Strict Unknown-Outcome Reconciliation: rejects verificationProbe via HTTP, refuses forged receipts, blocks resume until reconciled', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);
    const srv = await startTestApiServer();
    try {
      const aliceHeaders = {
        Authorization: 'Bearer valid.alice.token',
        'Content-Type': 'application/json',
      };

      const plan = generateTaskPlan(
        'thread_reconcile_1',
        'Consequential interrupted operation',
        [
          {
            title: 'Write state',
            description: 'Write remote state',
            actionType: 'write',
            params: { key: 'alpha' },
          },
        ],
        { callerKey: 'uid:user_alice_v1' },
      );
      const stepId = plan.steps[0]!.id;
      const attemptId = recordConsequentialStepDispatch(plan.taskId, stepId, {
        callerKey: 'uid:user_alice_v1',
        threadId: 'thread_reconcile_1',
      });
      setStepUnknownOutcome(plan.taskId, stepId, 'Connection dropped mid-request', {
        callerKey: 'uid:user_alice_v1',
        threadId: 'thread_reconcile_1',
      });

      // Unreconciled unknown_outcome blocks orchestrator.resumeTask
      const orchestrator = new IntelligenceOrchestrator();
      await assert.rejects(
        () =>
          orchestrator.resumeTask({
            taskId: plan.taskId,
            callerKey: 'uid:user_alice_v1',
            threadId: 'thread_reconcile_1',
          }),
        (err: unknown) =>
          err instanceof TaskValidationError &&
          err.code === 'STEP_UNKNOWN_OUTCOME_UNRECONCILED' &&
          err.httpStatus === 409,
      );

      // Client sending verificationProbe: true via HTTP must be rejected with 400 INVALID_VERIFICATION_PROBE
      const probeRes = await fetch(`${srv.baseUrl}/api/tasks/${plan.taskId}/reconcile`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_reconcile_1',
          stepId,
          outcome: 'success',
          verificationProbe: true,
        }),
      });
      assert.equal(probeRes.status, 400);
      const probeBody = (await probeRes.json()) as { code?: string };
      assert.equal(probeBody.code, 'INVALID_VERIFICATION_PROBE');

      // Non-function verificationProbe passed directly to store must also throw 400
      assert.throws(
        () =>
          reconcileUnknownOutcome(
            plan.taskId,
            stepId,
            'success',
            'Attempt with boolean probe',
            {
              callerKey: 'uid:user_alice_v1',
              threadId: 'thread_reconcile_1',
              verificationProbe: true as unknown as () => { verified: boolean; outcome: 'success' | 'failed' },
            },
          ),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'INVALID_VERIFICATION_PROBE',
      );

      // Forged receipt via HTTP must be rejected with 409 UNVERIFIED_OUTCOME_SUCCESS
      const forgedRes = await fetch(`${srv.baseUrl}/api/tasks/${plan.taskId}/reconcile`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_reconcile_1',
          stepId,
          outcome: 'success',
          executionReceipt: 'rcpt_forged_1234567890abcdef',
        }),
      });
      assert.equal(forgedRes.status, 409);
      const forgedBody = (await forgedRes.json()) as { code?: string };
      assert.equal(forgedBody.code, 'UNVERIFIED_OUTCOME_SUCCESS');

      // When server ledger actually confirms the execution, exact receipt reconciliation succeeds
      const stored = getTaskPlan(plan.taskId, 'thread_reconcile_1', 'uid:user_alice_v1')!;
      stored.steps[0]!.status = 'running';
      const receipt = confirmConsequentialStepExecution(
        plan.taskId,
        stepId,
        attemptId,
        'Committed on server',
        { callerKey: 'uid:user_alice_v1', threadId: 'thread_reconcile_1' },
      );
      // Simulate delayed receipt reconciliation
      stored.steps[0]!.status = 'unknown_outcome';
      stored.status = 'paused';

      const verifiedRes = await fetch(`${srv.baseUrl}/api/tasks/${plan.taskId}/reconcile`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_reconcile_1',
          stepId,
          outcome: 'success',
          executionReceipt: receipt,
        }),
      });
      assert.equal(verifiedRes.status, 200);
      const verifiedBody = (await verifiedRes.json()) as {
        taskPlan: { status: string; steps: Array<{ status: string }> };
      };
      assert.equal(verifiedBody.taskPlan.steps[0]!.status, 'completed');
      assert.equal(verifiedBody.taskPlan.status, 'completed');

      // Manual failure acknowledgement also works cleanly
      const plan2 = generateTaskPlan(
        'thread_reconcile_2',
        'Manual failure ack test',
        [{ title: 'Delete item', description: 'Delete target item', actionType: 'delete' }],
        { callerKey: 'uid:user_alice_v1' },
      );
      setStepUnknownOutcome(plan2.taskId, plan2.steps[0]!.id, 'Timed out', {
        callerKey: 'uid:user_alice_v1',
        threadId: 'thread_reconcile_2',
      });
      const failAckRes = await fetch(`${srv.baseUrl}/api/tasks/${plan2.taskId}/reconcile`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          threadId: 'thread_reconcile_2',
          stepId: plan2.steps[0]!.id,
          outcome: 'failed',
          details: 'Confirmed not applied in target system',
        }),
      });
      assert.equal(failAckRes.status, 200);
      const failAckBody = (await failAckRes.json()) as {
        taskPlan: { status: string; pauseReason?: string; steps: Array<{ status: string }> };
      };
      assert.equal(failAckBody.taskPlan.steps[0]!.status, 'failed');
      assert.equal(failAckBody.taskPlan.status, 'paused');
      assert.equal(failAckBody.taskPlan.pauseReason, 'step_reconciled_failed');
    } finally {
      await srv.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('7. Checkpoint Storage Hardening: 0700/0600 permissions, .gitignore entry, fail-loud write errors with memory rollback', () => {
    const gitignoreContent = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
    assert.match(gitignoreContent, /\.ultron-task-checkpoints\//);

    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);
    try {
      const plan = generateTaskPlan(
        'thread_perm_1',
        'Permission verification',
        [{ title: 'Read summary', description: 'Read project summary', actionType: 'read' }],
        { callerKey: 'user:alice' },
      );

      if (process.platform !== 'win32') {
        const dirMode = fs.statSync(tempDir).mode & 0o777;
        assert.equal(dirMode, 0o700, `Expected checkpoint dir mode 0700, got ${dirMode.toString(8)}`);
        const planPath = path.join(tempDir, `${plan.taskId}.task.json`);
        const fileMode = fs.statSync(planPath).mode & 0o777;
        assert.equal(fileMode, 0o600, `Expected checkpoint file mode 0600, got ${fileMode.toString(8)}`);
      }

      // Fail-loud persistence test: pointing checkpoint dir at a regular file forces EEXIST/ENOTDIR on write
      const blockingFilePath = path.join(tempDir, 'not-a-directory');
      fs.writeFileSync(blockingFilePath, 'locked');
      configureTaskStoreDirForTesting(blockingFilePath);

      assert.throws(
        () =>
          generateTaskPlan(
            'thread_perm_fail',
            'Must fail loudly when disk cannot persist',
            [{ title: 'Read test', description: 'Read test', actionType: 'read' }],
            { callerKey: 'user:alice' },
          ),
        (err: unknown) =>
          err instanceof TaskPersistenceError &&
          err.code === 'STORAGE_WRITE_FAILED' &&
          err.httpStatus === 500,
      );

      // Restore valid dir and verify rolled-back failed plan is NOT present in memory
      configureTaskStoreDirForTesting(tempDir);
      assert.equal(getTaskPlan('thread_perm_fail', 'thread_perm_fail', 'user:alice'), null);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('8. Media Asset Fail-Closed Ownership & Missing Content-Type Binary Sniffing', async () => {
    const srv = await startTestApiServer();
    const createdMediaFiles: string[] = [];
    const mediaCacheDir = path.resolve(process.cwd(), '.ultron-media-cache');

    try {
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      const stored = await saveMediaBuffer(pngBytes, 'image/png', 'uid:user_alice_v1');
      const assetPath = path.join(mediaCacheDir, stored.assetId);
      const metaPath = path.join(mediaCacheDir, `${stored.assetId}.meta.json`);
      createdMediaFiles.push(assetPath, metaPath);

      // Owner Alice gets 200
      const aliceRes = await fetch(`${srv.baseUrl}${stored.url}`, {
        headers: { Authorization: 'Bearer valid.alice.token' },
      });
      assert.equal(aliceRes.status, 200);

      // Different user Bob gets 403
      const bobRes = await fetch(`${srv.baseUrl}${stored.url}`, {
        headers: { Authorization: 'Bearer valid.bob.token' },
      });
      assert.equal(bobRes.status, 403);

      // Corrupted .meta.json sidecar fails closed with 403 even for Alice
      fs.writeFileSync(metaPath, '{invalid-json', 'utf8');
      const corruptedRes = await fetch(`${srv.baseUrl}${stored.url}`, {
        headers: { Authorization: 'Bearer valid.alice.token' },
      });
      assert.equal(corruptedRes.status, 403);

      // Missing .meta.json sidecar fails closed with 403 even for Alice
      fs.unlinkSync(metaPath);
      const missingRes = await fetch(`${srv.baseUrl}${stored.url}`, {
        headers: { Authorization: 'Bearer valid.alice.token' },
      });
      assert.equal(missingRes.status, 403);

      // Binary payload sniffing unit checks
      assert.equal(isLikelyBinaryPayload(pngBytes), true);
      assert.equal(isLikelyBinaryPayload(Buffer.from('%PDF-1.7\n1 0 obj')), true);
      assert.equal(isLikelyBinaryPayload(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])), true);
      assert.equal(isLikelyBinaryPayload(Buffer.from('hello\0world')), true);
      assert.equal(
        isLikelyBinaryPayload(Buffer.from('Plain UTF-8 documentation text with unicode: café 🚀\n', 'utf8')),
        false,
      );

      // safeFetchText with omitted Content-Type header must reject binary PNG payload
      const fakePublicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
      await assert.rejects(
        () =>
          safeFetchText('https://example.com/no-header-png', {
            lookupAll: fakePublicLookup,
            requestImpl: async () => ({
              statusCode: 200,
              headers: {},
              body: pngBytes,
            }),
          }),
        (err: unknown) => err instanceof UrlFetchError && err.code === 'unsupported_content',
      );

      // safeFetchText with omitted Content-Type header allows valid UTF-8 text
      const okText = await safeFetchText('https://example.com/no-header-txt', {
        lookupAll: fakePublicLookup,
        requestImpl: async () => ({
          statusCode: 200,
          headers: {},
          body: Buffer.from('Valid UTF-8 plain text without content-type header.', 'utf8'),
        }),
      });
      assert.equal(okText.text, 'Valid UTF-8 plain text without content-type header.');
    } finally {
      await srv.close();
      for (const file of createdMediaFiles) {
        try {
          fs.unlinkSync(file);
        } catch {
          // ignore already deleted
        }
      }
    }
  });

  await t.test('9. V1 Approved Four-Model Chat Allowlist Invariant (Backend & Frontend)', () => {
    const expected = [
      'gemini-4-hydrogen',
      'gemini-3.1-flash-lite',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
    ];
    const backendIds = V1_APPROVED_CHAT_MODELS.map((m) => m.modelId);
    assert.deepEqual(backendIds, expected);

    const commandDockSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/CommandDock.tsx'),
      'utf8',
    );
    const pillIds = [...commandDockSrc.matchAll(/id:\s*'(gemini-[^']+|openai\/[^']+)'/g)].map(
      (m) => m[1],
    );
    assert.deepEqual(pillIds, expected);
  });

  await t.test('10. Task Checkpoint Recovery Atomicity, Full Checksum Coverage, Quarantine & Ledger Fail-Loud Invariants', () => {
    const tempDir = createTempCheckpointDir('ultron-v1-checkpoint-');
    setupCleanTempStore(tempDir);

    try {
      // 10a. Full checksum coverage: tampering with previously unchecksummed fields (pauseReason, currentStepIndex, step.error, step.executable) must be caught and quarantined
      const plan = generateTaskPlan(
        'thread_chk_1',
        'Verify full checksum and quarantine on tamper',
        [
          { title: 'Step A', description: 'Read docs', actionType: 'read' },
          { title: 'Step B', description: 'Summarize docs', actionType: 'summarize' },
        ],
        { callerKey: 'uid:user_alice_v1' },
      );

      const planFile = path.join(tempDir, `${plan.taskId}.task.json`);
      const originalRaw = JSON.parse(fs.readFileSync(planFile, 'utf8'));

      // Tamper with currentStepIndex without updating checksum
      const tampered = structuredClone(originalRaw);
      tampered.currentStepIndex = 1;
      fs.writeFileSync(planFile, JSON.stringify(tampered, null, 2), 'utf8');

      reloadTaskStoreFromDisk();
      assert.equal(
        getTaskPlan(plan.taskId, 'thread_chk_1', 'uid:user_alice_v1'),
        null,
        'Plan with tampered currentStepIndex must be rejected',
      );

      // Verify the tampered file was quarantined (.corrupt.) rather than unlinked
      const filesAfterQuarantine = fs.readdirSync(tempDir);
      const quarantinedTaskFiles = filesAfterQuarantine.filter((f) =>
        f.startsWith(`${plan.taskId}.task.json.corrupt.`),
      );
      assert.equal(
        quarantinedTaskFiles.length,
        1,
        'Tampered .task.json file must be preserved in quarantine rather than deleted',
      );

      // 10b. Corrupted _execution_ledger.json must fail loudly with LEDGER_CORRUPTED and never fall back to an empty ledger
      const ledgerPath = path.join(tempDir, '_execution_ledger.json');
      fs.writeFileSync(ledgerPath, '{corrupted-ledger-json', 'utf8');
      configureTaskStoreDirForTesting(tempDir);

      assert.throws(
        () => reloadTaskStoreFromDisk(),
        (err: unknown) =>
          err instanceof TaskPersistenceError &&
          err.code === 'LEDGER_CORRUPTED' &&
          err.httpStatus === 500,
      );

      // Subsequent lazy initialization attempt (getTaskPlan -> ensureStoreInitialized) must ALSO fail deterministically rather than treating ledger as empty
      assert.throws(
        () => getTaskPlan(plan.taskId, 'thread_chk_1', 'uid:user_alice_v1'),
        (err: unknown) =>
          err instanceof TaskPersistenceError && err.code === 'LEDGER_CORRUPTED',
      );

      const ledgerSnapshots = fs
        .readdirSync(tempDir)
        .filter((f) => f.startsWith('_execution_ledger.json.corrupt.'));
      assert.equal(
        ledgerSnapshots.length,
        1,
        'Corrupted execution ledger must have a forensic .corrupt. snapshot preserved',
      );

      // Remove corrupted ledger and verify structurally invalid ledger array record also fails loudly
      fs.writeFileSync(ledgerPath, JSON.stringify([{ key: 'invalid_record' }]), 'utf8');
      assert.throws(
        () => reloadTaskStoreFromDisk(),
        (err: unknown) =>
          err instanceof TaskPersistenceError && err.code === 'LEDGER_CORRUPTED',
      );
      fs.unlinkSync(ledgerPath);

      // 10c. Corrupted _approvals.json must fail loudly with APPROVAL_STORE_CORRUPTED
      const approvalsPath = path.join(tempDir, '_approvals.json');
      fs.writeFileSync(approvalsPath, 'not-valid-json', 'utf8');
      assert.throws(
        () => reloadTaskStoreFromDisk(),
        (err: unknown) =>
          err instanceof TaskPersistenceError &&
          err.code === 'APPROVAL_STORE_CORRUPTED' &&
          err.httpStatus === 500,
      );
      fs.unlinkSync(approvalsPath);

      // 10d. Interrupted running consequential step recovery must durably persist before reloadTaskStoreFromDisk succeeds
      reloadTaskStoreFromDisk();
      const runningPlan = generateTaskPlan(
        'thread_rec_1',
        'Test interrupted running step recovery persistence',
        [{ title: 'Consequential step', description: 'Mutate external data', actionType: 'write' }],
        { callerKey: 'uid:user_alice_v1' },
      );
      issueApprovalTicket(
        runningPlan.taskId,
        runningPlan.steps[0]!.id,
        'write',
        {},
        { callerKey: 'uid:user_alice_v1', threadId: 'thread_rec_1' },
      );
      recordConsequentialStepDispatch(runningPlan.taskId, runningPlan.steps[0]!.id, {
        callerKey: 'uid:user_alice_v1',
        threadId: 'thread_rec_1',
      });

      const runningPlanPath = path.join(tempDir, `${runningPlan.taskId}.task.json`);
      const onDiskBeforeRestart = JSON.parse(fs.readFileSync(runningPlanPath, 'utf8'));
      assert.equal(onDiskBeforeRestart.steps[0].status, 'running');

      // Reload from disk simulating server restart; recovery must rewrite step to unknown_outcome on disk
      reloadTaskStoreFromDisk();
      const recoveredInMem = getTaskPlan(runningPlan.taskId, 'thread_rec_1', 'uid:user_alice_v1');
      assert.ok(recoveredInMem);
      assert.equal(recoveredInMem.status, 'paused');
      assert.equal(recoveredInMem.pauseReason, 'interrupted_consequential_step');
      assert.equal(recoveredInMem.steps[0]?.status, 'unknown_outcome');

      const onDiskAfterRestart = JSON.parse(fs.readFileSync(runningPlanPath, 'utf8'));
      assert.equal(onDiskAfterRestart.steps[0].status, 'unknown_outcome');
      assert.equal(onDiskAfterRestart.status, 'paused');

      // 10e. Transient filesystem error during hydration must not poison the process
      const badFilePath = path.join(tempDir, 'file-instead-of-dir');
      fs.writeFileSync(badFilePath, 'blocker', 'utf8');
      configureTaskStoreDirForTesting(badFilePath);
      assert.throws(
        () => getTaskPlan(runningPlan.taskId, 'thread_rec_1', 'uid:user_alice_v1'),
        (err: unknown) => err instanceof TaskPersistenceError,
      );
      // Point back to valid directory -> deterministic recovery succeeds
      configureTaskStoreDirForTesting(tempDir);
      const afterRecovery = getTaskPlan(runningPlan.taskId, 'thread_rec_1', 'uid:user_alice_v1');
      assert.ok(afterRecovery);
      assert.equal(afterRecovery.taskId, runningPlan.taskId);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('11. Media Asset Fail-Closed Authorization on Undefined or Empty ownerKey', async () => {
    resetRateLimitStoresForTesting();
    let simulatedAsset: {
      assetId: string;
      filePath: string;
      mimeType: string;
      ext: string;
      size: number;
      ownerKey?: string;
      metadataStatus?: 'valid' | 'missing' | 'corrupted';
    } | null = null;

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
              sub: 'user_alice_v1',
              uid: 'user_alice_v1',
              iat: nowSec - 10,
              exp: nowSec + 3600,
            } as DecodedIdToken;
          }
          throw new Error('Invalid token');
        },
      },
      resolveMediaAssetPath: async () => simulatedAsset,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const aliceAuthHeaders = { Authorization: 'Bearer valid.alice.token' };

      // 11.0 Unauthenticated guest must fail closed with 401
      const guestMediaRes = await fetch(`${baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2.png`);
      assert.equal(guestMediaRes.status, 401);

      // 11a. metadataStatus: 'valid' but ownerKey: undefined -> must fail closed with 403
      simulatedAsset = {
        assetId: 'a1b2c3d4e5f6a1b2.png',
        filePath: '/tmp/nonexistent.png',
        mimeType: 'image/png',
        ext: 'png',
        size: 64,
        metadataStatus: 'valid',
        ownerKey: undefined,
      };
      const undefinedOwnerRes = await fetch(`${baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2.png`, {
        headers: aliceAuthHeaders,
      });
      assert.equal(undefinedOwnerRes.status, 403);

      // 11b. metadataStatus: 'valid' but ownerKey: '   ' (whitespace) -> must fail closed with 403
      simulatedAsset = {
        ...simulatedAsset,
        ownerKey: '   ',
      };
      const emptyOwnerRes = await fetch(`${baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2.png`, {
        headers: aliceAuthHeaders,
      });
      assert.equal(emptyOwnerRes.status, 403);

      // 11c. metadataStatus: undefined even when ownerKey matches -> must fail closed with 403
      simulatedAsset = {
        ...simulatedAsset,
        metadataStatus: undefined,
        ownerKey: 'uid:user_alice_v1',
      };
      const missingStatusRes = await fetch(`${baseUrl}/api/media/assets/a1b2c3d4e5f6a1b2.png`, {
        headers: aliceAuthHeaders,
      });
      assert.equal(missingStatusRes.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await t.test('12. All-or-Nothing Task Plan Step Validation on /api/tasks/plan, /api/chat, and generateTaskPlan()', async () => {
    const tempDir = createTempCheckpointDir('ultron-v1-stepval-');
    setupCleanTempStore(tempDir);
    const srv = await startTestApiServer();

    try {
      // 12a. Direct generateTaskPlan() rejects malformed step entries and over-length fields instead of coercing/truncating
      assert.throws(
        () =>
          generateTaskPlan(
            'thread_val_1',
            'Test invalid step element',
            [
              { title: 'Valid step 1', description: 'Valid', actionType: 'read' },
              null as unknown as { title: string; description: string },
            ],
            { callerKey: 'uid:user_alice_v1' },
          ),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'INVALID_STEP',
      );

      assert.throws(
        () =>
          generateTaskPlan(
            'thread_val_1',
            'Test empty title',
            [{ title: '   ', description: 'Missing title', actionType: 'read' }],
            { callerKey: 'uid:user_alice_v1' },
          ),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'INVALID_STEP_TITLE',
      );

      assert.throws(
        () =>
          generateTaskPlan(
            'thread_val_1',
            'Test over-length title',
            [{ title: 'T'.repeat(201), description: 'Too long title', actionType: 'read' }],
            { callerKey: 'uid:user_alice_v1' },
          ),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'INVALID_STEP_TITLE',
      );

      assert.throws(
        () =>
          generateTaskPlan(
            'thread_val_1',
            'Test over-length description',
            [{ title: 'Valid title', description: 'D'.repeat(2001), actionType: 'read' }],
            { callerKey: 'uid:user_alice_v1' },
          ),
        (err: unknown) =>
          err instanceof TaskValidationError && err.code === 'INVALID_STEP_DESCRIPTION',
      );

      assert.throws(
        () =>
          generateTaskPlan(
            'thread_val_1',
            'Test over-length actionType',
            [{ title: 'Valid title', description: 'Valid', actionType: 'a'.repeat(101) }],
            { callerKey: 'uid:user_alice_v1' },
          ),
        (err: unknown) => err instanceof TaskValidationError && err.code === 'INVALID_ACTION_TYPE',
      );

      // 12b. POST /api/tasks/plan rejects mixed valid + malformed steps with 400 (does not drop malformed entries)
      const mixedStepsRes = await fetch(`${srv.baseUrl}/api/tasks/plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          threadId: 'thread_val_http',
          goal: 'Should reject partial malformed steps array',
          autoExecute: false,
          steps: [
            { title: 'Valid first step', description: 'Read docs', actionType: 'read' },
            { description: 'Missing title field', actionType: 'summarize' },
          ],
        }),
      });
      assert.equal(mixedStepsRes.status, 400);
      const mixedBody = (await mixedStepsRes.json()) as { code?: string };
      assert.equal(mixedBody.code, 'INVALID_STEP_TITLE');

      // 12c. POST /api/tasks/plan rejects explicit empty steps: [] with 400 EMPTY_STEPS
      const emptyStepsRes = await fetch(`${srv.baseUrl}/api/tasks/plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          threadId: 'thread_val_http',
          goal: 'Should reject explicit empty steps array',
          autoExecute: false,
          steps: [],
        }),
      });
      assert.equal(emptyStepsRes.status, 400);
      const emptyBody = (await emptyStepsRes.json()) as { code?: string };
      assert.equal(emptyBody.code, 'EMPTY_STEPS');

      // 12d. POST /api/chat rejects malformed rawTaskSteps with 400 before opening SSE stream
      const chatBadStepsRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          prompt: 'Execute my custom steps',
          mode: 'normal',
          enableTaskPlanning: true,
          rawTaskSteps: [
            { title: 'Step 1', description: 'Valid step', actionType: 'read' },
            { title: '', description: 'Invalid empty title', actionType: 'read' },
          ],
        }),
      });
      assert.equal(chatBadStepsRes.status, 400);
      const chatBadStepsBody = (await chatBadStepsRes.json()) as { code?: string };
      assert.equal(chatBadStepsBody.code, 'INVALID_STEP_TITLE');
    } finally {
      await srv.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
