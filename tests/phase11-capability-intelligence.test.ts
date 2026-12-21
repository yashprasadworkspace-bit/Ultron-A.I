import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getConfiguredFirebaseProjectId } from '../server/ledger.ts';

import {
  classifyStepRisk,
  generateTaskPlan,
  getTaskPlan,
  listThreadTaskPlans,
  modifyTaskPlan,
  issueApprovalTicket,
  verifyAndConsumeApprovalTicket,
  requestFreshApproval,
  setStepUnknownOutcome,
  reconcileUnknownOutcome,
  recordConsequentialStepDispatch,
  confirmConsequentialStepExecution,
  reloadTaskStoreFromDisk,
  configureTaskStoreDirForTesting,
  resetTaskStoreForTesting,
  TaskValidationError,
  TaskAccessDeniedError,
  MAX_TASK_STEPS,
  type TaskStep,
} from '../server/providers/taskStore.ts';
import {
  IntelligenceOrchestrator,
  classifyTaskIntent,
  buildCapabilityBadgesForTurn,
  defaultOrchestrator,
} from '../server/providers/orchestrator.ts';
import {
  applyDebateSseEvent,
  createInitialDebateStreamState,
} from '../src/lib/debateSse.ts';

function createTempCheckpointDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-phase11-test-'));
}

function setupCleanTempStore(tempDir: string): void {
  configureTaskStoreDirForTesting(tempDir);
  resetTaskStoreForTesting();
}

test('Phase 11 & 11.1: Capability Intelligence & Adaptive Task Execution Suite', async (t) => {
  await t.test('1. Conservative risk classification: unknown/ambiguous actions and consequential params default to consequential', () => {
    // Allowlisted read/synthesis steps without consequential text/params are safe
    assert.equal(classifyStepRisk('read', 'Fetch documentation on React hooks', 'Read docs'), 'safe');
    assert.equal(classifyStepRisk('analyze', 'Evaluate system throughput metrics', 'Analyze metrics'), 'safe');
    assert.equal(classifyStepRisk('grounded_search', 'Verify public benchmark numbers', 'Search web'), 'safe');

    // Explicit consequential actionTypes
    assert.equal(classifyStepRisk('delete', 'Remove old thread records', 'Delete records'), 'consequential');
    assert.equal(classifyStepRisk('write', 'Save updated configuration', 'Write config'), 'consequential');
    assert.equal(classifyStepRisk('send', 'Send summary via webhook', 'Send webhook'), 'consequential');
    assert.equal(classifyStepRisk('purchase', 'Checkout monthly subscription', 'Purchase'), 'consequential');

    // Unknown or empty actionTypes fail closed -> consequential
    assert.equal(classifyStepRisk('unknown_custom_op', 'Read some harmless notes', 'Custom'), 'consequential');
    assert.equal(classifyStepRisk('', 'Read some harmless notes', 'Empty action'), 'consequential');
    assert.equal(classifyStepRisk('   ', 'Read some harmless notes', 'Whitespace action'), 'consequential');

    // Ambiguous step with empty title and description fails closed -> consequential
    assert.equal(classifyStepRisk('read', '', ''), 'consequential');

    // Safe actionType with consequential keywords in description or title fails closed -> consequential
    assert.equal(classifyStepRisk('read', 'Read and delete the production user table', 'Inspect DB'), 'consequential');
    assert.equal(classifyStepRisk('analyze', 'Analyze metrics', 'Overwrite system settings'), 'consequential');
    assert.equal(classifyStepRisk('summarize', 'Execute rm -rf /tmp/cache', 'Summarize'), 'consequential');

    // Safe actionType with consequential parameter keys or values fails closed -> consequential
    assert.equal(
      classifyStepRisk('read', 'Check configuration state', 'Check config', { overwrite: true }),
      'consequential',
    );
    assert.equal(
      classifyStepRisk('analyze', 'Review payload', 'Review', { nested: { command: 'DROP TABLE users;' } }),
      'consequential',
    );
  });

  await t.test('2. Bounded task planning: enforces MAX_TASK_STEPS and assigns deterministic risk & capability badges', () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_bounds_1',
      'Research and deploy configuration',
      [
        { title: 'Search docs', description: 'Search official documentation', actionType: 'grounded_search' },
        { title: 'Overwrite config', description: 'Overwrite the deployment config file', actionType: 'write', params: { target: 'prod.json' } },
      ],
      { callerKey: 'user:alice' },
    );

    assert.equal(plan.steps.length, 2);
    assert.equal(plan.steps[0]!.risk, 'safe');
    assert.equal(plan.steps[1]!.risk, 'consequential');
    assert.ok(plan.capabilityBadges.length >= 2);

    // Exceeding MAX_TASK_STEPS (12) must throw TaskValidationError
    const tooManySteps = Array.from({ length: MAX_TASK_STEPS + 1 }, (_, idx) => ({
      title: `Step ${idx + 1}`,
      description: `Read item ${idx + 1}`,
      actionType: 'read',
    }));
    assert.throws(
      () => generateTaskPlan('thread_bounds_1', 'Too many steps', tooManySteps, { callerKey: 'user:alice' }),
      (err: unknown) => err instanceof TaskValidationError && err.code === 'MAX_STEPS_EXCEEDED',
    );
  });

  await t.test('3. Server-authoritative approval tokens: rejects step.id, forged tokens, replayed tokens, and parameter tampering', () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_auth_1',
      'Delete archived logs',
      [
        {
          title: 'Delete logs',
          description: 'Delete old log records',
          actionType: 'delete',
          params: { table: 'logs', olderThanDays: 30 },
        },
      ],
      { callerKey: 'user:alice' },
    );
    const step = plan.steps[0]!;

    // Rejects attempting to pass step.id or forged token before ticket is issued
    assert.equal(
      verifyAndConsumeApprovalTicket(plan.taskId, step.id, step.actionType, step.params, step.id, {
        callerKey: 'user:alice',
        threadId: 'thread_auth_1',
      }),
      false,
    );
    assert.equal(
      verifyAndConsumeApprovalTicket(plan.taskId, step.id, step.actionType, step.params, 'appr_forged_token_12345', {
        callerKey: 'user:alice',
        threadId: 'thread_auth_1',
      }),
      false,
    );

    // Issue real server-authoritative approval ticket
    const ticket = issueApprovalTicket(
      plan.taskId,
      step.id,
      step.actionType,
      step.params,
      {
        callerKey: 'user:alice',
        threadId: 'thread_auth_1',
      },
    );
    assert.ok(ticket.approvalToken.startsWith('appr_'));
    assert.equal(ticket.planVersion, 1);

    // Rejects wrong callerKey
    assert.equal(
      verifyAndConsumeApprovalTicket(
        plan.taskId,
        step.id,
        step.actionType,
        step.params,
        ticket.approvalToken,
        {
          callerKey: 'user:mallory',
          threadId: 'thread_auth_1',
        },
      ),
      false,
    );

    // Rejects wrong threadId
    assert.equal(
      verifyAndConsumeApprovalTicket(
        plan.taskId,
        step.id,
        step.actionType,
        step.params,
        ticket.approvalToken,
        {
          callerKey: 'user:alice',
          threadId: 'thread_wrong',
        },
      ),
      false,
    );

    // Rejects mutated parameters (paramsHash mismatch)
    assert.equal(
      verifyAndConsumeApprovalTicket(
        plan.taskId,
        step.id,
        step.actionType,
        { table: 'users', olderThanDays: 0 },
        ticket.approvalToken,
        {
          callerKey: 'user:alice',
          threadId: 'thread_auth_1',
        },
      ),
      false,
    );

    // Succeeds with exact bound callerKey, threadId, actionType, params, and approvalToken
    assert.equal(
      verifyAndConsumeApprovalTicket(
        plan.taskId,
        step.id,
        step.actionType,
        step.params,
        ticket.approvalToken,
        {
          callerKey: 'user:alice',
          threadId: 'thread_auth_1',
        },
      ),
      true,
    );

    // Single-use: immediate replay of the same token is rejected
    assert.equal(
      verifyAndConsumeApprovalTicket(
        plan.taskId,
        step.id,
        step.actionType,
        step.params,
        ticket.approvalToken,
        {
          callerKey: 'user:alice',
          threadId: 'thread_auth_1',
        },
      ),
      false,
    );
  });

  await t.test('4. Plan modification & fresh approval: increments planVersion and invalidates prior approval tickets', () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_mod_1',
      'Update configuration',
      [
        {
          title: 'Write settings',
          description: 'Write new timeout settings',
          actionType: 'write',
          params: { timeoutSec: 30 },
        },
      ],
      { callerKey: 'user:alice' },
    );
    const step = plan.steps[0]!;

    const ticket1 = issueApprovalTicket(plan.taskId, step.id, step.actionType, step.params, {
      callerKey: 'user:alice',
      threadId: 'thread_mod_1',
    });
    assert.equal(ticket1.planVersion, 1);

    // Modify step parameters -> increments planVersion to 2 and invalidates ticket1
    const modifiedPlan = modifyTaskPlan(
      plan.taskId,
      {
        stepUpdates: [
          {
            stepId: step.id,
            params: { timeoutSec: 60 },
          },
        ],
      },
      {
        threadId: 'thread_mod_1',
        callerKey: 'user:alice',
      },
    );
    assert.equal(modifiedPlan.planVersion, 2);

    // Old ticket1 is now invalid even if passed with old or new params
    assert.equal(
      verifyAndConsumeApprovalTicket(
        plan.taskId,
        step.id,
        step.actionType,
        { timeoutSec: 60 },
        ticket1.approvalToken,
        {
          callerKey: 'user:alice',
          threadId: 'thread_mod_1',
        },
      ),
      false,
    );

    // Request fresh approval -> increments planVersion and issues fresh token
    const ticket2 = issueApprovalTicket(plan.taskId, step.id, step.actionType, { timeoutSec: 60 }, {
      callerKey: 'user:alice',
      threadId: 'thread_mod_1',
    });
    const freshTicket = requestFreshApproval(plan.taskId, step.id, step.actionType, { timeoutSec: 60 }, {
      callerKey: 'user:alice',
      threadId: 'thread_mod_1',
    });
    assert.ok(freshTicket.planVersion > ticket2.planVersion);
    assert.notEqual(freshTicket.approvalToken, ticket2.approvalToken);

    // ticket2 was invalidated by requestFreshApproval
    assert.equal(
      verifyAndConsumeApprovalTicket(plan.taskId, step.id, step.actionType, { timeoutSec: 60 }, ticket2.approvalToken, {
        callerKey: 'user:alice',
        threadId: 'thread_mod_1',
      }),
      false,
    );

    // freshTicket works
    assert.equal(
      verifyAndConsumeApprovalTicket(plan.taskId, step.id, step.actionType, { timeoutSec: 60 }, freshTicket.approvalToken, {
        callerKey: 'user:alice',
        threadId: 'thread_mod_1',
      }),
      true,
    );
  });

  await t.test('5. Strict callerKey and threadId isolation across all task store operations', () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_owner_A',
      'Analyze private financial report',
      [{ title: 'Read report', description: 'Read Q4 revenue', actionType: 'read' }],
      { callerKey: 'user:owner_1' },
    );

    // Owner with matching threadId and callerKey can retrieve and list
    assert.ok(getTaskPlan(plan.taskId, 'thread_owner_A', 'user:owner_1'));
    assert.equal(listThreadTaskPlans('thread_owner_A', 'user:owner_1').length, 1);

    // Different callerKey on same threadId gets null / empty list
    assert.equal(getTaskPlan(plan.taskId, 'thread_owner_A', 'user:intruder_2'), null);
    assert.equal(listThreadTaskPlans('thread_owner_A', 'user:intruder_2').length, 0);

    // Same callerKey on wrong threadId gets null
    assert.equal(getTaskPlan(plan.taskId, 'thread_wrong_B', 'user:owner_1'), null);

    // Intruder cannot pause, cancel, modify, or issue approvals
    assert.throws(
      () => defaultOrchestrator.pauseTask(plan.taskId, { threadId: 'thread_owner_A', callerKey: 'user:intruder_2' }),
      (err: unknown) => err instanceof TaskAccessDeniedError && err.httpStatus === 403,
    );
    assert.throws(
      () => defaultOrchestrator.cancelTask(plan.taskId, { threadId: 'thread_owner_A', callerKey: 'user:intruder_2' }),
      (err: unknown) => err instanceof TaskAccessDeniedError && err.httpStatus === 403,
    );
  });

  await t.test('6. Unknown outcome reconciliation & duplicate consequential execution prevention', () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_recon_1',
      'Publish release artifact',
      [
        {
          title: 'Publish release',
          description: 'Publish release notes externally',
          actionType: 'publish',
          params: { version: '1.2.0' },
        },
      ],
      { callerKey: 'user:alice' },
    );
    const step = plan.steps[0]!;

    // Simulate interrupted consequential step entering unknown_outcome
    const interrupted = setStepUnknownOutcome(
      plan.taskId,
      step.id,
      'Connection dropped while publishing release',
      {
        callerKey: 'user:alice',
        threadId: 'thread_recon_1',
      },
    );
    assert.ok(interrupted);
    assert.equal(interrupted.steps[0]!.status, 'unknown_outcome');
    assert.equal(interrupted.status, 'paused');

    // Attempt to reconcile as 'success' WITHOUT server-verified receipt or verificationProbe MUST fail with 409
    assert.throws(
      () =>
        reconcileUnknownOutcome(
          plan.taskId,
          step.id,
          'success',
          'User claims it worked without proof',
          {
            callerKey: 'user:alice',
            threadId: 'thread_recon_1',
          },
        ),
      (err: unknown) =>
        err instanceof TaskValidationError &&
        err.code === 'UNVERIFIED_OUTCOME_SUCCESS' &&
        err.httpStatus === 409,
    );

    // Reconciling as 'failed' is always permitted and transitions step to 'failed' truthfully
    const markedFailed = reconcileUnknownOutcome(
      plan.taskId,
      step.id,
      'failed',
      'Confirmed release was not published',
      {
        callerKey: 'user:alice',
        threadId: 'thread_recon_1',
      },
    );
    assert.ok(markedFailed);
    assert.equal(markedFailed.steps[0]!.status, 'failed');

    // Now test reconciliation with a server-side verificationProbe (or execution ledger receipt)
    const plan2 = generateTaskPlan(
      'thread_recon_2',
      'Write database checkpoint',
      [
        {
          title: 'Write checkpoint',
          description: 'Persist checkpoint record',
          actionType: 'write',
          params: { checkpointId: 'chk_99' },
        },
      ],
      { callerKey: 'user:alice' },
    );
    const step2 = plan2.steps[0]!;

    // Dispatch and confirm execution in server ledger before interruption occurs
    const attemptId = recordConsequentialStepDispatch(plan2.taskId, step2.id, {
      callerKey: 'user:alice',
      threadId: 'thread_recon_2',
    });
    const receipt = confirmConsequentialStepExecution(
      plan2.taskId,
      step2.id,
      attemptId,
      'Checkpoint chk_99 committed',
    );
    assert.ok(receipt.startsWith('rcpt_'));

    // Attempting to dispatch the same consequential step again must be blocked by the idempotent ledger
    assert.throws(
      () =>
        recordConsequentialStepDispatch(plan2.taskId, step2.id, {
          callerKey: 'user:alice',
          threadId: 'thread_recon_2',
        }),
      (err: unknown) =>
        err instanceof TaskValidationError &&
        err.code === 'DUPLICATE_CONSEQUENTIAL_EXECUTION' &&
        err.httpStatus === 409,
    );
  });

  await t.test('7. Persistent checkpoint integrity: survives reload from disk and rejects tampered checksums', () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_persist_1',
      'Analyze and summarize architecture',
      [
        { title: 'Read architecture', description: 'Read system architecture doc', actionType: 'read' },
        { title: 'Summarize findings', description: 'Summarize key patterns', actionType: 'summarize' },
      ],
      { callerKey: 'user:bob' },
    );

    // Reload from disk into a fresh memory map
    reloadTaskStoreFromDisk();

    const reloaded = getTaskPlan(plan.taskId, 'thread_persist_1', 'user:bob');
    assert.ok(reloaded);
    assert.equal(reloaded.goal, 'Analyze and summarize architecture');
    assert.equal(reloaded.steps.length, 2);

    // Tamper with the checkpoint file on disk without updating its SHA-256 checksum
    const checkpointFile = path.join(tempDir, `${plan.taskId}.task.json`);
    const rawJson = JSON.parse(fs.readFileSync(checkpointFile, 'utf8'));
    rawJson.steps[0].risk = 'safe';
    rawJson.steps[0].actionType = 'delete'; // Tampered!
    fs.writeFileSync(checkpointFile, JSON.stringify(rawJson, null, 2), 'utf8');

    reloadTaskStoreFromDisk();
    const afterTamper = getTaskPlan(plan.taskId, 'thread_persist_1', 'user:bob');
    assert.equal(afterTamper, null, 'Tampered checkpoint file must be rejected on checksum mismatch');
  });

  await t.test('8. Bounded batch execution: runs safe steps, pauses at consequential step with approval ticket, and resumes on approval', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_exec_1',
      'Read metrics, update config, and summarize',
      [
        { title: 'Read metrics', description: 'Read current latency metrics', actionType: 'read' },
        { title: 'Update config', description: 'Overwrite config thresholds', actionType: 'write', params: { thresholdMs: 250 } },
        { title: 'Summarize result', description: 'Summarize final state', actionType: 'summarize' },
      ],
      { callerKey: 'user:alice' },
    );

    const sseEvents: Array<{ event: string; data: unknown }> = [];
    const executedStepIds: string[] = [];

    const afterFirstBatch = await defaultOrchestrator.executeTaskPlanBatch({
      taskId: plan.taskId,
      threadId: 'thread_exec_1',
      callerKey: 'user:alice',
      writer: {
        send: (ev: string, data: unknown) => sseEvents.push({ event: ev, data }),
      },
      stepExecutor: async (step: TaskStep) => {
        executedStepIds.push(step.id);
        return `Completed: ${step.title}`;
      },
    });

    // Step 1 (safe) completed; Step 2 (consequential) paused in waiting_approval with server-issued token; Step 3 still pending
    assert.equal(afterFirstBatch.status, 'waiting_approval');
    assert.equal(afterFirstBatch.steps[0]!.status, 'completed');
    assert.equal(afterFirstBatch.steps[1]!.status, 'waiting_approval');
    assert.ok(afterFirstBatch.steps[1]!.approvalToken?.startsWith('appr_'));
    assert.equal(afterFirstBatch.steps[2]!.status, 'pending');
    assert.deepEqual(executedStepIds, [afterFirstBatch.steps[0]!.id]);
    assert.ok(sseEvents.some((e) => e.event === 'approval_required'));

    // Approve Step 2 with its real server-issued approvalToken and continue the batch
    const approvalToken = afterFirstBatch.steps[1]!.approvalToken!;
    const afterApproval = await defaultOrchestrator.approveAndExecuteTaskStep({
      taskId: plan.taskId,
      stepId: afterFirstBatch.steps[1]!.id,
      approvalToken,
      actionType: afterFirstBatch.steps[1]!.actionType,
      params: afterFirstBatch.steps[1]!.params,
      threadId: 'thread_exec_1',
      callerKey: 'user:alice',
      writer: {
        send: (ev: string, data: unknown) => sseEvents.push({ event: ev, data }),
      },
      stepExecutor: async (step: TaskStep) => {
        executedStepIds.push(step.id);
        return `Completed: ${step.title}`;
      },
      continueBatch: true,
    });

    assert.equal(afterApproval.status, 'completed');
    assert.equal(afterApproval.steps[1]!.status, 'completed');
    assert.ok(afterApproval.steps[1]!.executionReceipt?.startsWith('rcpt_'));
    assert.equal(afterApproval.steps[2]!.status, 'completed');
    assert.ok(afterApproval.completionReport);
    assert.equal(afterApproval.completionReport.accomplished.length, 3);
    assert.ok(sseEvents.some((e) => e.event === 'task_completed'));
  });

  await t.test('9. AbortSignal propagation: aborting an in-flight consequential step transitions to unknown_outcome (never completed)', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const plan = generateTaskPlan(
      'thread_abort_1',
      'Delete staging cache',
      [
        {
          title: 'Delete cache',
          description: 'Purge staging cache entries',
          actionType: 'delete',
          params: { env: 'staging' },
        },
      ],
      { callerKey: 'user:alice' },
    );
    const step = plan.steps[0]!;
    const ticket = issueApprovalTicket(plan.taskId, step.id, step.actionType, step.params, {
      callerKey: 'user:alice',
      threadId: 'thread_abort_1',
    });

    const abortController = new AbortController();
    let observedSignalAborted = false;

    const afterAbort = await defaultOrchestrator.approveAndExecuteTaskStep({
      taskId: plan.taskId,
      stepId: step.id,
      approvalToken: ticket.approvalToken,
      actionType: step.actionType,
      params: step.params,
      threadId: 'thread_abort_1',
      callerKey: 'user:alice',
      parentSignal: abortController.signal,
      stepExecutor: async (_step: TaskStep, sig: AbortSignal) => {
        // Abort while consequential execution is in flight
        abortController.abort();
        observedSignalAborted = sig.aborted;
        throw new Error('Request aborted mid-flight');
      },
    });

    assert.equal(observedSignalAborted, true);
    assert.equal(afterAbort.steps[0]!.status, 'unknown_outcome');
    assert.equal(afterAbort.status, 'paused');
  });

  await t.test('10. IntelligenceOrchestrator & SSE reducer integration: emits capability_badges and task events without breaking chat flow', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    // 1. Verify intent classification & badge builder
    assert.equal(
      classifyTaskIntent(
        { prompt: 'Write a TypeScript binary search tree', mode: 'normal' },
        { enableWebGrounding: false, requestInteractiveCanvas: false },
      ),
      'code',
    );
    const badges = buildCapabilityBadgesForTurn({
      taskKind: 'code',
      actuallyEnableWebSearch: true,
      hasAttachments: true,
      requestInteractiveCanvas: false,
      prompt: 'Analyze attached spec and write TypeScript code',
    });
    assert.ok(badges.some((b) => b.capability === 'grounded_search'));
    assert.ok(badges.some((b) => b.capability === 'document_analysis'));
    assert.ok(badges.some((b) => b.capability === 'code_synthesis'));

    // 2. Verify SSE reducer consumes capability_badges, task_plan_created, step_status_update, approval_required, and task_completed
    let state = createInitialDebateStreamState({ mode: 'normal', initialLabel: 'Thinking…' });
    state = applyDebateSseEvent(state, 'capability_badges', {
      capabilityBadges: badges,
    }).nextState;
    assert.equal(state.capabilityBadges?.length, badges.length);

    const samplePlan = generateTaskPlan(
      'thread_sse_1',
      'Step 1 read and Step 2 write',
      [
        { title: 'Read', description: 'Read spec', actionType: 'read' },
        { title: 'Write', description: 'Overwrite spec', actionType: 'write' },
      ],
      { callerKey: 'user:alice' },
    );

    state = applyDebateSseEvent(state, 'task_plan_created', {
      taskPlan: samplePlan,
    }).nextState;
    assert.ok(state.taskPlan);
    assert.equal(state.taskPlan.taskId, samplePlan.taskId);
    assert.equal(state.taskPlan.steps.length, 2);

    state = applyDebateSseEvent(state, 'step_status_update', {
      taskId: samplePlan.taskId,
      stepId: samplePlan.steps[0]!.id,
      status: 'completed',
      result: 'Read completed cleanly',
      planStatus: 'running',
    }).nextState;
    assert.equal(state.taskPlan?.steps[0]?.status, 'completed');
    assert.equal(state.taskPlan?.steps[0]?.result, 'Read completed cleanly');

    state = applyDebateSseEvent(state, 'approval_required', {
      taskId: samplePlan.taskId,
      stepId: samplePlan.steps[1]!.id,
      approvalToken: 'appr_sse_token_999',
      expiresAt: Date.now() + 60_000,
    }).nextState;
    assert.equal(state.taskPlan?.status, 'waiting_approval');
    assert.equal(state.taskPlan?.steps[1]?.status, 'waiting_approval');
    assert.equal(state.taskPlan?.steps[1]?.approvalToken, 'appr_sse_token_999');

    // 3. Verify IntelligenceOrchestrator.runNormalMode with enableTaskPlanning: true
    const mockRouter = {
      selectCandidates: () => [
        {
          provider: 'groq',
          model: 'llama-3.3-70b-versatile',
          label: 'Llama 3.3 70B',
        },
      ],
      getAdapter: () => ({
        supportsWebSearch: false,
        supportsWebGrounding: false,
        supportsImageAttachments: false,
      }),
      executeTask: async (_task: unknown, _input: unknown, opts?: { onDelta?: (t: string) => void }) => {
        opts?.onDelta?.('Synthesized answer with adaptive task planning.');
        return {
          provider: 'groq' as const,
          model: 'llama-3.3-70b-versatile',
          requestedModel: 'llama-3.3-70b-versatile',
          actualModel: 'llama-3.3-70b-versatile',
          label: 'Llama 3.3 70B',
          isFallback: false,
          routingTrace: {
            taskKind: 'normal' as const,
            selectedProvider: 'groq' as const,
            selectedModel: 'llama-3.3-70b-versatile',
            candidatesEvaluated: 1,
            reason: 'test',
          },
          result: {
            text: 'Synthesized answer with adaptive task planning.',
            citations: [],
            searchExecuted: false,
          },
        };
      },
    };

    const orchestrator = new IntelligenceOrchestrator({
      router: mockRouter as unknown as ConstructorParameters<typeof IntelligenceOrchestrator>[0] extends { router?: infer R } | undefined ? NonNullable<R> : never,
    });

    const emittedEvents: Array<{ event: string; data: unknown }> = [];
    await orchestrator.runNormalMode(
      {
        prompt: '1. Analyze system architecture\n2. Overwrite production config',
        history: [],
        mode: 'normal',
        threadId: 'thread_orch_1',
        callerKey: 'user:alice',
        enableTaskPlanning: true,
        stepExecutor: async (step: TaskStep) => `Executed step: ${step.title}`,
      },
      {
        send: (event: string, data: unknown) => {
          emittedEvents.push({ event, data });
        },
      },
    );

    assert.ok(emittedEvents.some((e) => e.event === 'capability_badges'));
    assert.ok(emittedEvents.some((e) => e.event === 'task_plan_created'));
    assert.ok(emittedEvents.some((e) => e.event === 'approval_required'));
    assert.ok(emittedEvents.some((e) => e.event === 'done'));
  });

  await t.test('11. HTTP /api/tasks/* endpoints enforce caller isolation, real approval tokens, and truthful reconciliation', async () => {
    const tempDir = createTempCheckpointDir();
    setupCleanTempStore(tempDir);

    const { createApiApp } = await import('../server.ts');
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
              sub: 'user_alice_p11',
              uid: 'user_alice_p11',
              iat: nowSec - 10,
              exp: nowSec + 3600,
            } as DecodedIdToken;
          }
          if (token === 'valid.bob.token') {
            return {
              aud: projectId,
              iss: `https://securetoken.google.com/${projectId}`,
              sub: 'user_bob_p11',
              uid: 'user_bob_p11',
              iat: nowSec - 10,
              exp: nowSec + 3600,
            } as DecodedIdToken;
          }
          throw new Error('Invalid token');
        },
      },
    });
    const server = app.listen(0);
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 0. Unauthenticated guest cannot create a task plan (401)
      const guestCreateRes = await fetch(`${baseUrl}/api/tasks/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          threadId: 'thread_http_1',
          goal: 'Unauthenticated attempt',
          autoExecute: false,
          steps: [{ title: 'Inspect', description: 'Read', actionType: 'read' }],
        }),
      });
      assert.equal(guestCreateRes.status, 401);

      // 1. Create a task plan with 1 safe step + 1 consequential step
      const createRes = await fetch(`${baseUrl}/api/tasks/plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          threadId: 'thread_http_1',
          goal: 'Inspect and overwrite config',
          autoExecute: false,
          steps: [
            { title: 'Inspect metrics', description: 'Read current latency metrics', actionType: 'read' },
            { title: 'Overwrite config', description: 'Overwrite prod config', actionType: 'write', params: { env: 'prod' } },
          ],
        }),
      });
      assert.equal(createRes.status, 200);
      const createdBody = (await createRes.json()) as { taskPlan: { taskId: string; steps: Array<{ id: string; risk: string }> } };
      const taskId = createdBody.taskPlan.taskId;
      assert.ok(taskId.startsWith('task_'));
      assert.equal(createdBody.taskPlan.steps[0]!.risk, 'safe');
      assert.equal(createdBody.taskPlan.steps[1]!.risk, 'consequential');

      // 2. Cross-caller isolation: different verified user cannot read or cancel the task
      const intruderGet = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}?threadId=thread_http_1`, {
        headers: { Authorization: 'Bearer valid.bob.token' },
      });
      assert.equal(intruderGet.status, 403);

      const intruderCancel = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.bob.token',
        },
        body: JSON.stringify({ threadId: 'thread_http_1' }),
      });
      assert.equal(intruderCancel.status, 403);

      // 3. Rejects forged approval token on /api/tasks/:taskId/approve
      const step2Id = createdBody.taskPlan.steps[1]!.id;
      const forgedApprove = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          threadId: 'thread_http_1',
          stepId: step2Id,
          approvalToken: step2Id, // Passing step.id instead of server-issued appr_ token must fail!
        }),
      });
      assert.equal(forgedApprove.status, 403);

      // 4. Pause, modify, and cancel lifecycle via HTTP
      const pauseRes = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/pause`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({ threadId: 'thread_http_1' }),
      });
      assert.equal(pauseRes.status, 200);
      const pausedBody = (await pauseRes.json()) as { taskPlan: { status: string } };
      assert.equal(pausedBody.taskPlan.status, 'paused');

      const modifyRes = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/modify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({
          threadId: 'thread_http_1',
          stepUpdates: [{ stepId: step2Id, title: 'Overwrite staging config', params: { env: 'staging' } }],
        }),
      });
      assert.equal(modifyRes.status, 200);
      const modifiedBody = (await modifyRes.json()) as { taskPlan: { planVersion: number } };
      assert.equal(modifiedBody.taskPlan.planVersion, 2);

      const cancelRes = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid.alice.token',
        },
        body: JSON.stringify({ threadId: 'thread_http_1' }),
      });
      assert.equal(cancelRes.status, 200);
      const cancelledBody = (await cancelRes.json()) as { taskPlan: { status: string } };
      assert.equal(cancelledBody.taskPlan.status, 'cancelled');
    } finally {
      server.close();
    }
  });
});
