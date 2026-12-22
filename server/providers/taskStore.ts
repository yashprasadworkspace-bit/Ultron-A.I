import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadTaskEnvelopeCloud, saveTaskEnvelopeCloud } from '../cloudStore.ts';

export type StepRisk = 'safe' | 'consequential';

export type SupportedUltronCapability =
  | 'grounded_search'
  | 'document_analysis'
  | 'code_synthesis'
  | 'reasoning_synthesis'
  | 'canvas_generation'
  | 'study_pack_generation'
  | 'memory_mutation'
  | 'settings_mutation'
  | 'thread_export_or_share'
  | 'data_write'
  | 'data_delete'
  | 'external_communication'
  | 'unsupported_external';

export type TaskStepStatus =
  | 'pending'
  | 'running'
  | 'waiting_approval'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unknown_outcome';

export type TaskPlanStatus =
  | 'planning'
  | 'running'
  | 'waiting_approval'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const EXECUTABLE_V1_CAPABILITIES: ReadonlySet<SupportedUltronCapability> = new Set([
  'grounded_search',
  'document_analysis',
  'code_synthesis',
  'reasoning_synthesis',
  'canvas_generation',
  'study_pack_generation',
]);

export function isCapabilityExecutableInV1(capability: SupportedUltronCapability): boolean {
  return EXECUTABLE_V1_CAPABILITIES.has(capability);
}

export interface CapabilityBadge {
  intent: string;
  capability: SupportedUltronCapability;
  toolsUsed: string[];
  risk: StepRisk;
  supported?: boolean;
  reason?: string;
  timestamp: number;
}

export interface TaskStep {
  id: string;
  title: string;
  description: string;
  actionType: string;
  capability: SupportedUltronCapability;
  executable?: boolean;
  params: Record<string, unknown>;
  risk: StepRisk;
  status: TaskStepStatus;
  retryCount: number;
  maxRetries: number;
  dependsOn?: string[];
  result?: string;
  error?: string;
  approvalToken?: string;
  approvalExpiresAt?: number;
  approvalParamsHash?: string;
  dispatchedAttemptId?: string;
  dispatchedAt?: number;
  completedAt?: number;
  executionReceipt?: string;
  reconciledBy?: 'server_ledger' | 'state_probe' | 'manual_failure_ack';
}

export interface TaskCompletionReport {
  taskId?: string;
  goal?: string;
  status?: TaskPlanStatus;
  completedSteps?: number;
  failedSteps?: number;
  unknownOutcomeSteps?: number;
  pendingSteps?: number;
  totalSteps?: number;
  summary?: string;
  accomplished: string[];
  outputsProduced: string[];
  failures: string[];
  remainingWork: string[];
  completedAt: number;
}

export interface TaskPlan {
  taskId: string;
  callerKey: string;
  threadId: string;
  goal: string;
  detectedIntent: string;
  capabilityBadges: CapabilityBadge[];
  planVersion: number;
  status: TaskPlanStatus;
  steps: TaskStep[];
  currentStepIndex: number;
  createdAt: number;
  updatedAt: number;
  batchTimeoutMs: number;
  pauseReason?: string;
  completionReport?: TaskCompletionReport;
  checksum?: string;
}

export interface ApprovalTicket {
  approvalToken: string;
  taskId: string;
  callerKey: string;
  threadId: string;
  planVersion: number;
  stepId: string;
  actionType: string;
  paramsHash: string;
  issuedAt: number;
  expiresAt: number;
}

export interface ConsequentialExecutionRecord {
  key: string; // `${taskId}:${stepId}`
  taskId: string;
  stepId: string;
  callerKey: string;
  threadId: string;
  attemptId: string;
  actionType: string;
  paramsHash: string;
  status: 'dispatched' | 'confirmed' | 'failed';
  receipt?: string;
  dispatchedAt: number;
  confirmedAt?: number;
}

export class TaskValidationError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = 'TaskValidationError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class TaskAccessDeniedError extends TaskValidationError {
  constructor(message = 'Access denied: task does not belong to this caller or thread.') {
    super('TASK_ACCESS_DENIED', message, 403);
    this.name = 'TaskAccessDeniedError';
  }
}

export class TaskStateTransitionError extends TaskValidationError {
  constructor(entity: 'task' | 'step', fromState: string, toState: string) {
    super(
      'INVALID_STATE_TRANSITION',
      `Invalid ${entity} state transition from "${fromState}" to "${toState}".`,
      409,
    );
    this.name = 'TaskStateTransitionError';
  }
}

export class TaskPersistenceError extends TaskValidationError {
  constructor(
    message = 'Failed to persist task execution state to checkpoint storage.',
    code = 'STORAGE_WRITE_FAILED',
    httpStatus = 500,
  ) {
    super(code, message, httpStatus);
    this.name = 'TaskPersistenceError';
  }
}

export const MAX_TASK_STEPS = 12;
export const MAX_SAFE_STEP_RETRIES = 2;
export const DEFAULT_BATCH_TIMEOUT_MS = 45_000;
export const APPROVAL_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const CHECKPOINT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_STORED_TASKS = 500;
const MAX_GOAL_CHARS = 10_000;
const MAX_STEP_TITLE_CHARS = 200;
const MAX_STEP_DESC_CHARS = 2_000;
const MAX_ACTION_TYPE_CHARS = 100;
const MAX_STEP_PARAMS_BYTES = 16_384;

let taskCheckpointDir = (process.env.VERCEL === '1' || process.env.VERCEL === 'true') ? path.join('/tmp', '.ultron-task-checkpoints') : path.resolve(process.cwd(), '.ultron-task-checkpoints');

const taskStore = new Map<string, TaskPlan>();
const activeApprovals = new Map<string, ApprovalTicket>();
const executionLedger = new Map<string, ConsequentialExecutionRecord>();
let isLoadedFromDisk = false;

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{3,128}$/;
const SAFE_STEP_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

function applyRestrictivePermissions(targetPath: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(targetPath, mode);
  } catch {
    // Best-effort on filesystems that do not support POSIX chmod
  }
}

function ensureCheckpointDir(): void {
  try {
    if (!fs.existsSync(taskCheckpointDir)) {
      fs.mkdirSync(taskCheckpointDir, { recursive: true, mode: 0o700 });
    }
    const stat = fs.statSync(taskCheckpointDir);
    if (!stat.isDirectory()) {
      throw new TaskPersistenceError('Checkpoint storage path is not a directory.');
    }
    applyRestrictivePermissions(taskCheckpointDir, 0o700);
  } catch (err) {
    if (err instanceof TaskPersistenceError) throw err;
    throw new TaskPersistenceError('Unable to initialize checkpoint storage directory.');
  }
}

function clonePlanSnapshot(plan: TaskPlan): TaskPlan {
  return structuredClone(plan);
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function canonicalizeValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(canonicalizeValue);
  }
  if (val && typeof val === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(val as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((val as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return val;
}

export function createHash(data: unknown): string {
  const canonical = JSON.stringify(canonicalizeValue(data ?? {}));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function computePlanChecksum(plan: Omit<TaskPlan, 'checksum'>): string {
  const payload = {
    taskId: plan.taskId,
    callerKey: plan.callerKey,
    threadId: plan.threadId,
    goal: plan.goal,
    detectedIntent: plan.detectedIntent,
    planVersion: plan.planVersion,
    status: plan.status,
    currentStepIndex: plan.currentStepIndex,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    batchTimeoutMs: plan.batchTimeoutMs,
    pauseReason: plan.pauseReason ?? null,
    completionReport: plan.completionReport ?? null,
    capabilityBadges: (plan.capabilityBadges ?? []).map((b) => ({
      intent: b.intent,
      capability: b.capability,
      toolsUsed: b.toolsUsed,
      risk: b.risk,
      timestamp: b.timestamp,
      supported: b.supported ?? null,
      reason: b.reason ?? null,
    })),
    steps: plan.steps.map((s) => ({
      id: s.id,
      title: s.title,
      description: s.description,
      actionType: s.actionType,
      capability: s.capability,
      executable:
        typeof s.executable === 'boolean'
          ? s.executable
          : isCapabilityExecutableInV1(s.capability),
      risk: s.risk,
      status: s.status,
      retryCount: s.retryCount ?? 0,
      maxRetries: s.maxRetries ?? 0,
      dependsOn: s.dependsOn ?? [],
      paramsHash: createHash(s.params),
      result: s.result ?? null,
      error: s.error ?? null,
      approvalToken: s.approvalToken ?? null,
      approvalExpiresAt: s.approvalExpiresAt ?? null,
      approvalParamsHash: s.approvalParamsHash ?? null,
      dispatchedAttemptId: s.dispatchedAttemptId ?? null,
      dispatchedAt: s.dispatchedAt ?? null,
      completedAt: s.completedAt ?? null,
      executionReceipt: s.executionReceipt ?? null,
      reconciledBy: s.reconciledBy ?? null,
    })),
  };
  return createHash(payload);
}

function getTaskFilePath(taskId: string): string | null {
  if (!SAFE_ID_REGEX.test(taskId)) return null;
  ensureCheckpointDir();
  const fullPath = path.resolve(taskCheckpointDir, `${taskId}.task.json`);
  if (!fullPath.startsWith(taskCheckpointDir + path.sep)) return null;
  return fullPath;
}

function getApprovalsFilePath(): string {
  ensureCheckpointDir();
  return path.resolve(taskCheckpointDir, '_approvals.json');
}

function getLedgerFilePath(): string {
  ensureCheckpointDir();
  return path.resolve(taskCheckpointDir, '_execution_ledger.json');
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  ensureCheckpointDir();
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(taskCheckpointDir + path.sep)) {
    throw new TaskPersistenceError('Refused to write checkpoint outside storage directory.');
  }
  const tmpPath = `${resolvedTarget}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    const serialized = JSON.stringify(data, null, 2);
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    applyRestrictivePermissions(tmpPath, 0o600);
    fs.renameSync(tmpPath, resolvedTarget);
    applyRestrictivePermissions(resolvedTarget, 0o600);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore secondary cleanup failure
    }
    if (err instanceof TaskPersistenceError) throw err;
    throw new TaskPersistenceError('Failed to persist task checkpoint atomically.');
  }
}

function persistApprovalsToDisk(): void {
  const list = Array.from(activeApprovals.values());
  atomicWriteJson(getApprovalsFilePath(), list);
}

function persistLedgerToDisk(): void {
  const list = Array.from(executionLedger.values());
  atomicWriteJson(getLedgerFilePath(), list);
}

function persistTaskPlanToDisk(plan: TaskPlan): void {
  const filePath = getTaskFilePath(plan.taskId);
  if (!filePath) {
    throw new TaskPersistenceError('Invalid task ID for checkpoint persistence.');
  }
  const copy: TaskPlan = { ...plan };
  delete copy.checksum;
  copy.checksum = computePlanChecksum(copy);
  atomicWriteJson(filePath, copy);
  plan.checksum = copy.checksum;
}

type LoadedPlanClassification =
  | { kind: 'valid'; plan: TaskPlan; mutated: boolean }
  | { kind: 'expired' }
  | { kind: 'corrupt'; reason: string };

function quarantineCorruptTaskFile(fullPath: string, nowMs = Date.now()): string {
  const resolved = path.resolve(fullPath);
  if (!resolved.startsWith(taskCheckpointDir + path.sep)) {
    throw new TaskPersistenceError(
      'Refused to quarantine checkpoint file outside storage directory.',
      'STORAGE_WRITE_FAILED',
      500,
    );
  }
  const quarantinePath = `${resolved}.corrupt.${nowMs}.${crypto.randomBytes(4).toString('hex')}`;
  fs.renameSync(resolved, quarantinePath);
  applyRestrictivePermissions(quarantinePath, 0o600);
  return quarantinePath;
}

function preserveCorruptStoreSnapshot(fullPath: string, rawContent: string, nowMs = Date.now()): void {
  const resolved = path.resolve(fullPath);
  if (!resolved.startsWith(taskCheckpointDir + path.sep)) return;
  try {
    const existingSnapshots = fs
      .readdirSync(taskCheckpointDir)
      .filter((f) => f.startsWith(`${path.basename(resolved)}.corrupt.`));
    if (existingSnapshots.length === 0) {
      const snapshotPath = `${resolved}.corrupt.${nowMs}.${crypto.randomBytes(4).toString('hex')}`;
      fs.writeFileSync(snapshotPath, rawContent, { encoding: 'utf8', mode: 0o600 });
      applyRestrictivePermissions(snapshotPath, 0o600);
    }
  } catch {
    // Best-effort forensic snapshot preservation; primary error will be thrown by caller
  }
}

function isValidApprovalTicketRecord(item: unknown): item is ApprovalTicket {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.approvalToken === 'string' &&
    obj.approvalToken.startsWith('appr_') &&
    typeof obj.taskId === 'string' &&
    SAFE_ID_REGEX.test(obj.taskId) &&
    typeof obj.callerKey === 'string' &&
    obj.callerKey.trim().length > 0 &&
    typeof obj.threadId === 'string' &&
    obj.threadId.trim().length > 0 &&
    typeof obj.planVersion === 'number' &&
    Number.isInteger(obj.planVersion) &&
    obj.planVersion >= 1 &&
    typeof obj.stepId === 'string' &&
    SAFE_STEP_ID_REGEX.test(obj.stepId) &&
    typeof obj.actionType === 'string' &&
    obj.actionType.trim().length > 0 &&
    typeof obj.paramsHash === 'string' &&
    obj.paramsHash.length === 64 &&
    typeof obj.issuedAt === 'number' &&
    Number.isFinite(obj.issuedAt) &&
    typeof obj.expiresAt === 'number' &&
    Number.isFinite(obj.expiresAt)
  );
}

function isValidExecutionLedgerRecord(item: unknown): item is ConsequentialExecutionRecord {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const obj = item as Record<string, unknown>;
  const validStatus =
    obj.status === 'dispatched' || obj.status === 'confirmed' || obj.status === 'failed';
  return (
    typeof obj.key === 'string' &&
    obj.key.includes(':') &&
    typeof obj.taskId === 'string' &&
    SAFE_ID_REGEX.test(obj.taskId) &&
    typeof obj.stepId === 'string' &&
    SAFE_STEP_ID_REGEX.test(obj.stepId) &&
    obj.key === `${obj.taskId}:${obj.stepId}` &&
    typeof obj.callerKey === 'string' &&
    obj.callerKey.trim().length > 0 &&
    typeof obj.threadId === 'string' &&
    obj.threadId.trim().length > 0 &&
    typeof obj.attemptId === 'string' &&
    obj.attemptId.trim().length > 0 &&
    typeof obj.actionType === 'string' &&
    obj.actionType.trim().length > 0 &&
    typeof obj.paramsHash === 'string' &&
    obj.paramsHash.length === 64 &&
    validStatus &&
    typeof obj.dispatchedAt === 'number' &&
    Number.isFinite(obj.dispatchedAt) &&
    (obj.receipt === undefined || typeof obj.receipt === 'string') &&
    (obj.confirmedAt === undefined ||
      (typeof obj.confirmedAt === 'number' && Number.isFinite(obj.confirmedAt)))
  );
}

function classifyLoadedPlan(
  raw: unknown,
  expectedTaskId: string | null,
  nowMs = Date.now(),
): LoadedPlanClassification {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { kind: 'corrupt', reason: 'Checkpoint payload is not a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.taskId !== 'string' ||
    !SAFE_ID_REGEX.test(obj.taskId) ||
    (expectedTaskId !== null && obj.taskId !== expectedTaskId) ||
    typeof obj.callerKey !== 'string' ||
    !obj.callerKey.trim() ||
    typeof obj.threadId !== 'string' ||
    !obj.threadId.trim() ||
    typeof obj.goal !== 'string' ||
    !obj.goal.trim() ||
    typeof obj.detectedIntent !== 'string' ||
    typeof obj.planVersion !== 'number' ||
    !Number.isInteger(obj.planVersion) ||
    obj.planVersion < 1 ||
    typeof obj.status !== 'string' ||
    typeof obj.currentStepIndex !== 'number' ||
    !Number.isInteger(obj.currentStepIndex) ||
    obj.currentStepIndex < 0 ||
    typeof obj.createdAt !== 'number' ||
    !Number.isFinite(obj.createdAt) ||
    typeof obj.updatedAt !== 'number' ||
    !Number.isFinite(obj.updatedAt) ||
    typeof obj.batchTimeoutMs !== 'number' ||
    !Number.isFinite(obj.batchTimeoutMs) ||
    !Array.isArray(obj.steps) ||
    obj.steps.length === 0 ||
    obj.steps.length > MAX_TASK_STEPS
  ) {
    return { kind: 'corrupt', reason: 'Checkpoint schema fields are missing or invalid.' };
  }

  for (const rawStep of obj.steps) {
    if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
      return { kind: 'corrupt', reason: 'Step entry is not a plain object.' };
    }
    const s = rawStep as Record<string, unknown>;
    if (
      typeof s.id !== 'string' ||
      !SAFE_STEP_ID_REGEX.test(s.id) ||
      typeof s.title !== 'string' ||
      !s.title.trim() ||
      typeof s.description !== 'string' ||
      typeof s.actionType !== 'string' ||
      typeof s.capability !== 'string' ||
      (s.risk !== 'safe' && s.risk !== 'consequential') ||
      typeof s.status !== 'string' ||
      !s.params ||
      typeof s.params !== 'object' ||
      Array.isArray(s.params)
    ) {
      return { kind: 'corrupt', reason: 'Step schema fields are missing or invalid.' };
    }
  }

  const storedChecksum = typeof obj.checksum === 'string' ? obj.checksum : '';
  if (!storedChecksum) {
    return { kind: 'corrupt', reason: 'Checkpoint checksum is missing.' };
  }

  const cloneForVerify = structuredClone(obj as unknown as TaskPlan);
  delete cloneForVerify.checksum;
  const expectedChecksum = computePlanChecksum(cloneForVerify);
  if (!timingSafeStringEqual(storedChecksum, expectedChecksum)) {
    return { kind: 'corrupt', reason: 'Checkpoint SHA-256 checksum mismatch.' };
  }

  try {
    validateTaskDependencies(cloneForVerify.steps);
  } catch {
    return { kind: 'corrupt', reason: 'Checkpoint step dependency graph is invalid.' };
  }

  // Only classify as expired AFTER structural and cryptographic integrity are verified
  if (nowMs - cloneForVerify.updatedAt > CHECKPOINT_TTL_MS) {
    return { kind: 'expired' };
  }

  // Reconcile any interrupted steps that were left in 'running' state during an ungraceful server restart
  let mutated = false;
  for (const step of cloneForVerify.steps) {
    if (typeof step.executable !== 'boolean') {
      step.executable = isCapabilityExecutableInV1(step.capability);
    }
    if (step.status === 'running') {
      if (step.risk === 'consequential') {
        step.status = 'unknown_outcome';
        step.error =
          'Server restarted while consequential action was in progress; outcome requires verification.';
        cloneForVerify.status = 'paused';
        cloneForVerify.pauseReason = 'interrupted_consequential_step';
      } else {
        step.status = 'paused';
        cloneForVerify.status = 'paused';
        cloneForVerify.pauseReason = 'server_restart_recovery';
      }
      mutated = true;
    }
  }
  cloneForVerify.checksum = computePlanChecksum(cloneForVerify);
  return { kind: 'valid', plan: cloneForVerify, mutated };
}

export function reloadTaskStoreFromDisk(nowMs = Date.now()): void {
  // Ensure directory exists and is accessible; throws TaskPersistenceError on failure without marking store loaded
  ensureCheckpointDir();

  let files: string[];
  try {
    files = fs.readdirSync(taskCheckpointDir);
  } catch (err) {
    if (err instanceof TaskPersistenceError) throw err;
    throw new TaskPersistenceError(
      'Unable to list checkpoint storage directory during hydration.',
      'STORAGE_READ_FAILED',
      500,
    );
  }

  const tempTasks = new Map<string, TaskPlan>();
  const tempApprovals = new Map<string, ApprovalTicket>();
  const tempLedger = new Map<string, ConsequentialExecutionRecord>();
  const mutatedPlansToPersist: TaskPlan[] = [];

  for (const file of files) {
    if (file === '_approvals.json') {
      const fullPath = path.resolve(taskCheckpointDir, file);
      let rawText: string;
      try {
        rawText = fs.readFileSync(fullPath, 'utf8');
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') continue;
        throw new TaskPersistenceError(
          'Unable to read approval tickets from checkpoint storage.',
          'STORAGE_READ_FAILED',
          500,
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        preserveCorruptStoreSnapshot(fullPath, rawText, nowMs);
        throw new TaskPersistenceError(
          'Approval ticket store (_approvals.json) is corrupted and could not be parsed.',
          'APPROVAL_STORE_CORRUPTED',
          500,
        );
      }

      if (!Array.isArray(parsed)) {
        preserveCorruptStoreSnapshot(fullPath, rawText, nowMs);
        throw new TaskPersistenceError(
          'Approval ticket store (_approvals.json) has an invalid root structure.',
          'APPROVAL_STORE_CORRUPTED',
          500,
        );
      }

      for (const item of parsed) {
        if (!isValidApprovalTicketRecord(item)) {
          preserveCorruptStoreSnapshot(fullPath, rawText, nowMs);
          throw new TaskPersistenceError(
            'Approval ticket store (_approvals.json) contains a malformed record.',
            'APPROVAL_STORE_CORRUPTED',
            500,
          );
        }
        if (item.expiresAt > nowMs) {
          tempApprovals.set(item.approvalToken, item);
        }
      }
      continue;
    }

    if (file === '_execution_ledger.json') {
      const fullPath = path.resolve(taskCheckpointDir, file);
      let rawText: string;
      try {
        rawText = fs.readFileSync(fullPath, 'utf8');
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') continue;
        throw new TaskPersistenceError(
          'Unable to read consequential execution ledger from checkpoint storage.',
          'STORAGE_READ_FAILED',
          500,
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        preserveCorruptStoreSnapshot(fullPath, rawText, nowMs);
        throw new TaskPersistenceError(
          'Consequential execution ledger (_execution_ledger.json) is corrupted and cannot be treated as empty.',
          'LEDGER_CORRUPTED',
          500,
        );
      }

      if (!Array.isArray(parsed)) {
        preserveCorruptStoreSnapshot(fullPath, rawText, nowMs);
        throw new TaskPersistenceError(
          'Consequential execution ledger (_execution_ledger.json) has an invalid root structure.',
          'LEDGER_CORRUPTED',
          500,
        );
      }

      for (const item of parsed) {
        if (!isValidExecutionLedgerRecord(item)) {
          preserveCorruptStoreSnapshot(fullPath, rawText, nowMs);
          throw new TaskPersistenceError(
            'Consequential execution ledger (_execution_ledger.json) contains a malformed record.',
            'LEDGER_CORRUPTED',
            500,
          );
        }
        tempLedger.set(item.key, item);
      }
      continue;
    }

    if (!file.endsWith('.task.json')) continue;
    const expectedTaskId = file.slice(0, -'.task.json'.length);
    const fullPath = path.resolve(taskCheckpointDir, file);
    if (!SAFE_ID_REGEX.test(expectedTaskId)) {
      quarantineCorruptTaskFile(fullPath, nowMs);
      continue;
    }

    let rawText: string;
    try {
      rawText = fs.readFileSync(fullPath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') continue;
      throw new TaskPersistenceError(
        `Failed to read task checkpoint "${file}" from storage.`,
        'STORAGE_READ_FAILED',
        500,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      quarantineCorruptTaskFile(fullPath, nowMs);
      continue;
    }

    const classified = classifyLoadedPlan(parsed, expectedTaskId, nowMs);
    if (classified.kind === 'corrupt') {
      quarantineCorruptTaskFile(fullPath, nowMs);
      continue;
    }
    if (classified.kind === 'expired') {
      try {
        fs.unlinkSync(fullPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') {
          throw new TaskPersistenceError(
            `Failed to remove expired checkpoint "${file}".`,
            'STORAGE_WRITE_FAILED',
            500,
          );
        }
      }
      continue;
    }

    if (classified.mutated) {
      mutatedPlansToPersist.push(classified.plan);
    }
    tempTasks.set(classified.plan.taskId, classified.plan);
  }

  // Durably persist all recovered interrupted tasks BEFORE publishing hydrated state
  for (const recoveredPlan of mutatedPlansToPersist) {
    persistTaskPlanToDisk(recoveredPlan);
  }

  // All loading, integrity checks, and recovery persistence succeeded -> publish atomically
  taskStore.clear();
  for (const [k, v] of tempTasks.entries()) {
    taskStore.set(k, v);
  }
  activeApprovals.clear();
  for (const [k, v] of tempApprovals.entries()) {
    activeApprovals.set(k, v);
  }
  executionLedger.clear();
  for (const [k, v] of tempLedger.entries()) {
    executionLedger.set(k, v);
  }
  isLoadedFromDisk = true;
}

function ensureStoreInitialized(): void {
  if (!isLoadedFromDisk) {
    reloadTaskStoreFromDisk();
  }
}

export function configureTaskStoreDirForTesting(customDir?: string): void {
  taskCheckpointDir = customDir
    ? path.resolve(customDir)
    : path.resolve(process.cwd(), '.ultron-task-checkpoints');
  isLoadedFromDisk = false;
}

// ============================================================================
// DETERMINISTIC, CONSERVATIVE RISK & CAPABILITY CLASSIFICATION
// ============================================================================

const SAFE_ACTION_ALLOWLIST = new Set<string>([
  'read',
  'search',
  'grounding',
  'grounded_search',
  'summarize',
  'analyze',
  'document_analysis',
  'synthesize',
  'reasoning_synthesis',
  'code_synthesis',
  'canvas_generation',
  'study_pack_generation',
  'classify',
  'review',
  'plan',
  'validate',
  'calculate',
  'compare',
]);

const CONSEQUENTIAL_ACTION_TYPES = new Set<string>([
  'write',
  'overwrite',
  'update',
  'modify',
  'edit',
  'save',
  'store',
  'persist',
  'create',
  'insert',
  'delete',
  'remove',
  'drop',
  'destroy',
  'purge',
  'clear',
  'reset',
  'wipe',
  'truncate',
  'publish',
  'share',
  'export',
  'post',
  'put',
  'patch',
  'send',
  'email',
  'message',
  'notify',
  'webhook',
  'upload',
  'deploy',
  'release',
  'purchase',
  'buy',
  'pay',
  'billing',
  'transfer',
  'auth',
  'settings',
  'config',
  'memory_mutation',
  'settings_mutation',
  'thread_export_or_share',
  'data_write',
  'data_delete',
  'external_communication',
  'unsupported_external',
  'action',
  'execute',
  'shell',
  'command',
]);

const CONSEQUENTIAL_TEXT_PATTERN =
  /\b(delete|remove|erase|purge|drop|destroy|wipe|truncate|clear|reset|overwrite|write|save|persist|mutate|modify|edit|update|insert|create\s+(?:a\s+|new\s+)?(?:record|user|account|file|table|entry|token|key|secret|webhook|resource|branch|deployment)|alter\s+table|migration|publish|broadcast|public\s+share|share\s+link|export\s+thread|send|email|smtp|sms|twilio|post\s+to|webhook|external\s+api|external\s+request|http\s+post|http\s+put|http\s+delete|http\s+patch|curl|wget|purchase|buy|checkout|payment|billing|charge|credit\s+card|bank\s+transfer|wire\s+money|withdraw|deposit|deploy|release|push\s+to|commit\s+to|revoke|grant|permission|role|api\s*key|secret|credential|password|shell|bash|sh\s+-c|exec|execute|eval|spawn|sudo|rm\s+-rf|unlink|rmdir|chmod|chown|kill|terminate|shutdown|reboot)\b/i;

const UNSUPPORTED_EXTERNAL_PATTERN =
  /\b(purchase|buy\s+now|checkout|payment|credit\s+card|bank\s+transfer|wire\s+money|send\s+email|smtp|send\s+sms|twilio|execute\s+shell|run\s+bash|rm\s+-rf|sudo\s+|deploy\s+to\s+aws|deploy\s+to\s+gcp)\b/i;

const CONSEQUENTIAL_PARAM_KEYS = new Set<string>([
  'overwrite',
  'delete',
  'destroy',
  'purge',
  'mutates',
  'mutation',
  'publish',
  'externalurl',
  'webhook',
  'webhookurl',
  'recipient',
  'email',
  'amount',
  'payment',
  'purchase',
  'command',
  'shell',
  'script',
  'sql',
  'password',
  'secret',
  'apikey',
  'token',
  'permission',
  'role',
]);

function hasConsequentialParamContent(value: unknown, depth = 0): boolean {
  if (depth > 5 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return CONSEQUENTIAL_TEXT_PATTERN.test(value);
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasConsequentialParamContent(item, depth + 1));
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (CONSEQUENTIAL_PARAM_KEYS.has(k.toLowerCase()) && Boolean(v)) {
        return true;
      }
      if (hasConsequentialParamContent(v, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

export function mapStepToCapability(
  actionType: string,
  title: string,
  description: string,
): SupportedUltronCapability {
  const normAction = (actionType || '').trim().toLowerCase();
  const combined = `${normAction} ${title || ''} ${description || ''}`.toLowerCase();

  if (UNSUPPORTED_EXTERNAL_PATTERN.test(combined)) {
    return 'unsupported_external';
  }
  if (/\b(delete|remove|erase|purge|drop|destroy|wipe|truncate|unlink|rmdir)\b/.test(combined)) {
    return 'data_delete';
  }
  if (/\b(publish|public\s+share|share\s+link|export\s+thread)\b/.test(combined)) {
    return 'thread_export_or_share';
  }
  if (/\b(setting|config|preference|account|password|theme\s+save|permission|role|grant|revoke)\b/.test(combined)) {
    return 'settings_mutation';
  }
  if (/\b(memory|remember|pin\s+memory|consolidate\s+memory)\b/.test(combined)) {
    return 'memory_mutation';
  }
  if (/\b(send|post|webhook|notify|external|message|upload|broadcast)\b/.test(combined)) {
    return 'external_communication';
  }
  if (/\b(write|overwrite|save|persist|update|insert|modify|edit|patch|put|reset|clear)\b/.test(combined)) {
    return 'data_write';
  }
  if (normAction === 'grounded_search' || normAction === 'search' || normAction === 'grounding' || /\b(web\s+search|search\s+sources|grounding|verify\s+citations|fetch\s+evidence)\b/.test(combined)) {
    return 'grounded_search';
  }
  if (normAction === 'canvas_generation' || /\b(interactive\s+canvas|live\s+preview|html\s+widget|svg\s+diagram)\b/.test(combined)) {
    return 'canvas_generation';
  }
  if (normAction === 'study_pack_generation' || /\b(study\s+pack|flashcard|mcq|revision\s+notes)\b/.test(combined)) {
    return 'study_pack_generation';
  }
  if (normAction === 'code_synthesis' || /\b(code|typescript|javascript|python|refactor|algorithm|function|component|schema|test)\b/.test(combined)) {
    return 'code_synthesis';
  }
  if (normAction === 'document_analysis' || /\b(document|attachment|pdf|docx|image|extract)\b/.test(combined)) {
    return 'document_analysis';
  }
  return 'reasoning_synthesis';
}

/**
 * Deterministic, conservative risk classification.
 * - Any unknown, missing, or ambiguous actionType defaults to 'consequential'.
 * - Only explicitly allowlisted read/synthesis actionTypes with zero consequential markers
 *   in their title, description, or parameters can be classified as 'safe'.
 */
export function classifyStepRisk(
  actionType: string,
  description: string,
  title = '',
  params?: Record<string, unknown>,
): StepRisk {
  const normAction = (actionType || '').trim().toLowerCase();
  if (!normAction || CONSEQUENTIAL_ACTION_TYPES.has(normAction)) {
    return 'consequential';
  }
  if (!SAFE_ACTION_ALLOWLIST.has(normAction)) {
    // Unknown or ambiguous operation -> conservatively require explicit approval
    return 'consequential';
  }

  const cleanDesc = (description || '').trim();
  const cleanTitle = (title || '').trim();
  // Ambiguous step with neither description nor title cannot be trusted as safe
  if (!cleanDesc && !cleanTitle) {
    return 'consequential';
  }

  const combinedText = `${normAction} ${cleanTitle} ${cleanDesc}`;
  if (CONSEQUENTIAL_TEXT_PATTERN.test(combinedText)) {
    return 'consequential';
  }

  if (params && hasConsequentialParamContent(params)) {
    return 'consequential';
  }

  const capability = mapStepToCapability(normAction, cleanTitle, cleanDesc);
  if (
    capability === 'data_delete' ||
    capability === 'data_write' ||
    capability === 'external_communication' ||
    capability === 'memory_mutation' ||
    capability === 'settings_mutation' ||
    capability === 'thread_export_or_share' ||
    capability === 'unsupported_external'
  ) {
    return 'consequential';
  }

  return 'safe';
}

// ============================================================================
// STATE TRANSITION ENFORCEMENT
// ============================================================================

const VALID_STEP_TRANSITIONS: Record<TaskStepStatus, ReadonlySet<TaskStepStatus>> = {
  pending: new Set(['running', 'waiting_approval', 'paused', 'cancelled', 'failed']),
  waiting_approval: new Set(['running', 'paused', 'cancelled', 'failed']),
  running: new Set(['completed', 'failed', 'paused', 'cancelled', 'unknown_outcome']),
  paused: new Set(['pending', 'running', 'waiting_approval', 'cancelled', 'failed']),
  unknown_outcome: new Set(['completed', 'failed', 'cancelled']),
  failed: new Set(['pending', 'running', 'cancelled']),
  completed: new Set([]), // Terminal: completed steps can never re-run
  cancelled: new Set([]), // Terminal: cancelled steps can never re-run
};

const VALID_TASK_TRANSITIONS: Record<TaskPlanStatus, ReadonlySet<TaskPlanStatus>> = {
  planning: new Set(['running', 'waiting_approval', 'paused', 'cancelled', 'failed', 'completed']),
  running: new Set(['waiting_approval', 'paused', 'completed', 'failed', 'cancelled']),
  waiting_approval: new Set(['running', 'paused', 'cancelled', 'failed']),
  paused: new Set(['running', 'waiting_approval', 'cancelled', 'failed']),
  failed: new Set(['running', 'paused', 'cancelled']),
  completed: new Set([]), // Terminal
  cancelled: new Set([]), // Terminal
};

export function assertValidStepTransition(from: TaskStepStatus, to: TaskStepStatus): void {
  if (from === to) return;
  const allowed = VALID_STEP_TRANSITIONS[from];
  if (!allowed || !allowed.has(to)) {
    throw new TaskStateTransitionError('step', from, to);
  }
}

export function assertValidTaskTransition(from: TaskPlanStatus, to: TaskPlanStatus): void {
  if (from === to) return;
  const allowed = VALID_TASK_TRANSITIONS[from];
  if (!allowed || !allowed.has(to)) {
    throw new TaskStateTransitionError('task', from, to);
  }
}

// ============================================================================
// STEP DEPENDENCY VALIDATION & EXECUTION ORDERING
// ============================================================================

export function validateTaskDependencies(
  steps: ReadonlyArray<{ id: string; dependsOn?: unknown }>,
): void {
  const stepIds = new Set<string>();
  for (const step of steps) {
    if (typeof step.id !== 'string' || !step.id.trim()) {
      throw new TaskValidationError('INVALID_STEP_ID', 'Every task step must have a valid ID.', 400);
    }
    if (stepIds.has(step.id)) {
      throw new TaskValidationError(
        'DUPLICATE_STEP_ID',
        `Duplicate step ID "${step.id}" in task plan.`,
        400,
      );
    }
    stepIds.add(step.id);
  }

  const adj = new Map<string, string[]>();

  for (const step of steps) {
    if (step.dependsOn === undefined) {
      adj.set(step.id, []);
      continue;
    }
    if (!Array.isArray(step.dependsOn)) {
      throw new TaskValidationError(
        'INVALID_DEPENDENCY',
        `Step "${step.id}" has an invalid dependsOn field; expected an array of step IDs.`,
        400,
      );
    }

    const seenDeps = new Set<string>();
    const deps: string[] = [];
    for (const rawDep of step.dependsOn) {
      if (typeof rawDep !== 'string' || !rawDep.trim()) {
        throw new TaskValidationError(
          'INVALID_DEPENDENCY',
          `Step "${step.id}" contains an empty or non-string dependency reference.`,
          400,
        );
      }
      const depId = rawDep.trim();
      if (depId === step.id) {
        throw new TaskValidationError(
          'SELF_DEPENDENCY',
          `Step "${step.id}" cannot depend on itself.`,
          400,
        );
      }
      if (!stepIds.has(depId)) {
        throw new TaskValidationError(
          'MISSING_DEPENDENCY',
          `Step "${step.id}" depends on unknown step "${depId}".`,
          400,
        );
      }
      if (seenDeps.has(depId)) {
        throw new TaskValidationError(
          'DUPLICATE_DEPENDENCY',
          `Step "${step.id}" lists duplicate dependency "${depId}".`,
          400,
        );
      }
      seenDeps.add(depId);
      deps.push(depId);
    }
    adj.set(step.id, deps);
  }

  // Detect cycles with 3-color DFS (0 = unvisited, 1 = visiting, 2 = visited)
  const color = new Map<string, 0 | 1 | 2>();
  const dfs = (nodeId: string): void => {
    color.set(nodeId, 1);
    const deps = adj.get(nodeId) ?? [];
    for (const depId of deps) {
      const state = color.get(depId) ?? 0;
      if (state === 1) {
        throw new TaskValidationError(
          'CYCLIC_DEPENDENCY',
          `Circular dependency detected involving steps "${nodeId}" and "${depId}".`,
          400,
        );
      }
      if (state === 0) {
        dfs(depId);
      }
    }
    color.set(nodeId, 2);
  };

  for (const id of stepIds) {
    if ((color.get(id) ?? 0) === 0) {
      dfs(id);
    }
  }
}

export interface StepDependencyCheck {
  satisfied: boolean;
  unmetStepIds: string[];
  failedOrBlockedStepIds: string[];
  unknownOutcomeStepIds: string[];
  reason?: string;
}

export function getUnsatisfiedDependencies(plan: TaskPlan, step: TaskStep): StepDependencyCheck {
  const deps = Array.isArray(step.dependsOn) ? step.dependsOn : [];
  if (deps.length === 0) {
    return {
      satisfied: true,
      unmetStepIds: [],
      failedOrBlockedStepIds: [],
      unknownOutcomeStepIds: [],
    };
  }

  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const unmetStepIds: string[] = [];
  const failedOrBlockedStepIds: string[] = [];
  const unknownOutcomeStepIds: string[] = [];

  for (const depId of deps) {
    const depStep = byId.get(depId);
    if (!depStep) {
      failedOrBlockedStepIds.push(depId);
      continue;
    }
    if (depStep.status === 'completed') {
      continue;
    }
    if (depStep.status === 'unknown_outcome') {
      unknownOutcomeStepIds.push(depId);
      failedOrBlockedStepIds.push(depId);
      continue;
    }
    if (depStep.status === 'failed' || depStep.status === 'cancelled') {
      failedOrBlockedStepIds.push(depId);
      continue;
    }
    unmetStepIds.push(depId);
  }

  const satisfied = unmetStepIds.length === 0 && failedOrBlockedStepIds.length === 0;
  let reason: string | undefined;
  if (unknownOutcomeStepIds.length > 0) {
    reason = `Blocked by unreconciled unknown_outcome dependency: ${unknownOutcomeStepIds.join(', ')}`;
  } else if (failedOrBlockedStepIds.length > 0) {
    reason = `Blocked by failed or cancelled dependency: ${failedOrBlockedStepIds.join(', ')}`;
  } else if (unmetStepIds.length > 0) {
    reason = `Waiting on prerequisite steps: ${unmetStepIds.join(', ')}`;
  }

  return {
    satisfied,
    unmetStepIds,
    failedOrBlockedStepIds,
    unknownOutcomeStepIds,
    reason,
  };
}

export function areStepDependenciesSatisfied(plan: TaskPlan, step: TaskStep): boolean {
  return getUnsatisfiedDependencies(plan, step).satisfied;
}

function buildCapabilityBadgesFromSteps(
  steps: ReadonlyArray<TaskStep>,
  detectedIntent: string,
  nowMs: number,
): CapabilityBadge[] {
  const badgesMap = new Map<SupportedUltronCapability, CapabilityBadge>();
  for (const step of steps) {
    if (!badgesMap.has(step.capability)) {
      const supported = isCapabilityExecutableInV1(step.capability);
      badgesMap.set(step.capability, {
        intent: detectedIntent || step.capability.replace(/_/g, ' '),
        capability: step.capability,
        toolsUsed:
          step.capability === 'grounded_search'
            ? ['ModelRouter', 'WebGrounding']
            : step.capability === 'canvas_generation'
              ? ['ModelRouter', 'InteractiveCanvas']
              : step.capability === 'document_analysis'
                ? ['ModelRouter', 'AttachmentIngestion']
                : ['ModelRouter', 'IntelligenceOrchestrator'],
        risk: step.risk,
        supported,
        ...(supported
          ? {}
          : {
              reason: `ULTRON V1 does not include a built-in backend executor for "${step.capability}".`,
            }),
        timestamp: nowMs,
      });
    }
  }
  return Array.from(badgesMap.values());
}

function validateAndCloneParams(params: unknown): Record<string, unknown> {
  if (params === undefined) return {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new TaskValidationError(
      'INVALID_STEP_PARAMS',
      'Step params must be a plain JSON object.',
      400,
    );
  }
  const serialized = JSON.stringify(params);
  if (serialized.length > MAX_STEP_PARAMS_BYTES) {
    throw new TaskValidationError(
      'STEP_PARAMS_TOO_LARGE',
      `Step params exceed the maximum allowed size (${MAX_STEP_PARAMS_BYTES} bytes).`,
      400,
    );
  }
  return { ...(params as Record<string, unknown>) };
}

// ============================================================================
// TASK PLAN CREATION & RETRIEVAL
// ============================================================================

export interface RawTaskStepInput {
  id?: string;
  title: string;
  description: string;
  actionType?: string;
  params?: Record<string, unknown>;
  dependsOn?: string[];
}

export interface GenerateTaskPlanOptions {
  callerKey?: string;
  detectedIntent?: string;
  batchTimeoutMs?: number;
  nowMs?: number;
}

export function generateTaskPlan(
  threadId: string,
  goal: string,
  rawSteps: RawTaskStepInput[],
  options: GenerateTaskPlanOptions = {},
): TaskPlan {
  ensureStoreInitialized();

  const cleanThreadId = (threadId || '').trim();
  if (!cleanThreadId) {
    throw new TaskValidationError('INVALID_THREAD_ID', 'A valid threadId is required.', 400);
  }
  const cleanGoal = (goal || '').trim();
  if (!cleanGoal) {
    throw new TaskValidationError('INVALID_GOAL', 'Task goal cannot be empty.', 400);
  }
  if (cleanGoal.length > MAX_GOAL_CHARS) {
    throw new TaskValidationError(
      'INVALID_GOAL',
      `Task goal cannot exceed ${MAX_GOAL_CHARS} characters.`,
      400,
    );
  }
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new TaskValidationError('EMPTY_STEPS', 'Task plan must contain at least 1 step.', 400);
  }
  if (rawSteps.length > MAX_TASK_STEPS) {
    throw new TaskValidationError(
      'MAX_STEPS_EXCEEDED',
      `Task plan cannot exceed ${MAX_TASK_STEPS} steps (received ${rawSteps.length}).`,
      400,
    );
  }

  const callerKey = (options.callerKey || 'default_caller').trim();
  const now = options.nowMs ?? Date.now();
  const taskId = `task_${crypto.randomUUID().replace(/-/g, '')}`;

  const explicitIds = new Set<string>();
  const positionalAliasMap = new Map<string, string>();
  const resolvedStepIds: string[] = [];

  for (let idx = 0; idx < rawSteps.length; idx++) {
    const raw = rawSteps[idx] as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TaskValidationError(
        'INVALID_STEP',
        `Step at index ${idx} must be a non-null plain object.`,
        400,
      );
    }
    const stepObj = raw as Record<string, unknown>;

    if (typeof stepObj.title !== 'string' || !stepObj.title.trim()) {
      throw new TaskValidationError(
        'INVALID_STEP_TITLE',
        `Step at index ${idx} must include a non-empty string title.`,
        400,
      );
    }
    if (stepObj.title.trim().length > MAX_STEP_TITLE_CHARS) {
      throw new TaskValidationError(
        'INVALID_STEP_TITLE',
        `Step at index ${idx} title cannot exceed ${MAX_STEP_TITLE_CHARS} characters.`,
        400,
      );
    }

    if (stepObj.description !== undefined) {
      if (typeof stepObj.description !== 'string') {
        throw new TaskValidationError(
          'INVALID_STEP_DESCRIPTION',
          `Step at index ${idx} description must be a string.`,
          400,
        );
      }
      if (stepObj.description.trim().length > MAX_STEP_DESC_CHARS) {
        throw new TaskValidationError(
          'INVALID_STEP_DESCRIPTION',
          `Step at index ${idx} description cannot exceed ${MAX_STEP_DESC_CHARS} characters.`,
          400,
        );
      }
    }

    if (stepObj.actionType !== undefined) {
      if (
        typeof stepObj.actionType !== 'string' ||
        stepObj.actionType.trim().length > MAX_ACTION_TYPE_CHARS
      ) {
        throw new TaskValidationError(
          'INVALID_ACTION_TYPE',
          `Step at index ${idx} actionType must be a string within ${MAX_ACTION_TYPE_CHARS} characters.`,
          400,
        );
      }
    }

    if (stepObj.id !== undefined) {
      if (typeof stepObj.id !== 'string' || !SAFE_STEP_ID_REGEX.test(stepObj.id.trim())) {
        throw new TaskValidationError(
          'INVALID_STEP_ID',
          `Invalid step ID at index ${idx}: must match ${SAFE_STEP_ID_REGEX.source}.`,
          400,
        );
      }
      const cleanStepId = stepObj.id.trim();
      if (explicitIds.has(cleanStepId)) {
        throw new TaskValidationError(
          'DUPLICATE_STEP_ID',
          `Duplicate step ID "${cleanStepId}" in task plan.`,
          400,
        );
      }
      explicitIds.add(cleanStepId);
      resolvedStepIds.push(cleanStepId);
    } else {
      const generatedId = `step_${idx + 1}_${crypto.randomUUID().slice(0, 6)}`;
      resolvedStepIds.push(generatedId);
      positionalAliasMap.set(`step_${idx + 1}`, generatedId);
    }
  }

  // Never let a positional alias shadow an explicit caller-supplied step ID
  for (const explicitId of explicitIds) {
    positionalAliasMap.delete(explicitId);
  }

  const steps: TaskStep[] = rawSteps.map((s, idx) => {
    // Default actionType to 'read' only if omitted; explicit empty or unknown string is preserved for conservative check
    const rawAction = s.actionType === undefined ? 'read' : s.actionType;
    const actionType = (typeof rawAction === 'string' ? rawAction.trim() : '') || 'unknown';
    const title = s.title.trim();
    const description = (typeof s.description === 'string' ? s.description : '').trim();
    const params = validateAndCloneParams(s.params);
    const risk = classifyStepRisk(actionType, description, title, params);
    const capability = mapStepToCapability(actionType, title, description);
    const executable = isCapabilityExecutableInV1(capability);

    let resolvedDependsOn: string[] | undefined;
    if (s.dependsOn !== undefined) {
      if (!Array.isArray(s.dependsOn)) {
        throw new TaskValidationError(
          'INVALID_DEPENDENCY',
          `Step "${resolvedStepIds[idx]}" has a non-array dependsOn field.`,
          400,
        );
      }
      if (s.dependsOn.length > 0) {
        resolvedDependsOn = s.dependsOn.map((dep) => {
          if (typeof dep !== 'string' || !dep.trim()) return String(dep ?? '');
          const cleanDep = dep.trim();
          return positionalAliasMap.get(cleanDep) ?? cleanDep;
        });
      }
    }

    return {
      id: resolvedStepIds[idx]!,
      title,
      description,
      actionType,
      capability,
      executable,
      params,
      risk,
      status: 'pending',
      retryCount: 0,
      maxRetries: risk === 'safe' ? MAX_SAFE_STEP_RETRIES : 0,
      ...(resolvedDependsOn && resolvedDependsOn.length > 0 ? { dependsOn: resolvedDependsOn } : {}),
    };
  });

  // Strict dependency graph validation (missing IDs, self-deps, duplicates, cycles)
  validateTaskDependencies(steps);

  const detectedIntent = options.detectedIntent || 'multi_step_task';
  const plan: TaskPlan = {
    taskId,
    callerKey,
    threadId: cleanThreadId,
    goal: cleanGoal,
    detectedIntent,
    capabilityBadges: buildCapabilityBadgesFromSteps(steps, detectedIntent, now),
    planVersion: 1,
    status: 'planning',
    steps,
    currentStepIndex: 0,
    createdAt: now,
    updatedAt: now,
    batchTimeoutMs: options.batchTimeoutMs ?? DEFAULT_BATCH_TIMEOUT_MS,
  };

  // Persist first so a storage failure never leaves an unpersisted phantom plan in memory
  persistTaskPlanToDisk(plan);

  // Bound total stored plans
  if (taskStore.size >= MAX_STORED_TASKS) {
    const oldest = Array.from(taskStore.values()).sort((a, b) => a.updatedAt - b.updatedAt)[0];
    if (oldest) {
      taskStore.delete(oldest.taskId);
      const oldPath = getTaskFilePath(oldest.taskId);
      if (oldPath && fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // ignore
        }
      }
    }
  }

  taskStore.set(taskId, plan);
  return plan;
}

export function getTaskPlan(
  taskId: string,
  threadId?: string,
  callerKey?: string,
  nowMs = Date.now(),
): TaskPlan | null {
  ensureStoreInitialized();
  const cleanId = (taskId || '').trim();
  if (!SAFE_ID_REGEX.test(cleanId)) return null;

  let plan = taskStore.get(cleanId) ?? null;
  if (!plan) {
    const filePath = getTaskFilePath(cleanId);
    if (filePath && fs.existsSync(filePath)) {
      let rawText: string;
      try {
        rawText = fs.readFileSync(filePath, 'utf8');
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') return null;
        throw new TaskPersistenceError(
          `Failed to read task checkpoint "${cleanId}" from storage.`,
          'STORAGE_READ_FAILED',
          500,
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        quarantineCorruptTaskFile(filePath, nowMs);
        return null;
      }

      const classified = classifyLoadedPlan(parsed, cleanId, nowMs);
      if (classified.kind === 'corrupt') {
        quarantineCorruptTaskFile(filePath, nowMs);
        return null;
      }
      if (classified.kind === 'expired') {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // ignore ENOENT
        }
        return null;
      }
      if (classified.mutated) {
        persistTaskPlanToDisk(classified.plan);
      }
      taskStore.set(classified.plan.taskId, classified.plan);
      plan = classified.plan;
    }
  }

  if (!plan) return null;

  if (nowMs - plan.updatedAt > CHECKPOINT_TTL_MS) {
    taskStore.delete(cleanId);
    return null;
  }

  if (threadId && plan.threadId !== threadId) {
    return null;
  }
  const effectiveCaller = (callerKey || 'default_caller').trim();
  if (plan.callerKey !== effectiveCaller) {
    return null;
  }
  return plan;
}

export function listThreadTaskPlans(
  threadId: string,
  callerKey = 'default_caller',
  nowMs = Date.now(),
): TaskPlan[] {
  ensureStoreInitialized();
  const effectiveCaller = (callerKey || 'default_caller').trim();
  const results: TaskPlan[] = [];
  for (const plan of taskStore.values()) {
    if (nowMs - plan.updatedAt > CHECKPOINT_TTL_MS) continue;
    if (plan.threadId !== threadId) continue;
    if (plan.callerKey !== effectiveCaller) continue;
    results.push(plan);
  }
  return results.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function updateTaskPlan(plan: TaskPlan, nowMs = Date.now()): TaskPlan {
  ensureStoreInitialized();
  const prevUpdatedAt = plan.updatedAt;
  const prevChecksum = plan.checksum;
  plan.updatedAt = nowMs;
  try {
    persistTaskPlanToDisk(plan);
    taskStore.set(plan.taskId, plan);
    return plan;
  } catch (err) {
    plan.updatedAt = prevUpdatedAt;
    plan.checksum = prevChecksum;
    throw err;
  }
}

export function invalidateApprovalsForTask(taskId: string, stepId?: string): void {
  const removed: Array<[string, ApprovalTicket]> = [];
  for (const [token, ticket] of activeApprovals.entries()) {
    if (ticket.taskId === taskId && (!stepId || ticket.stepId === stepId)) {
      removed.push([token, ticket]);
      activeApprovals.delete(token);
    }
  }
  if (removed.length > 0) {
    try {
      persistApprovalsToDisk();
    } catch (err) {
      for (const [token, ticket] of removed) {
        activeApprovals.set(token, ticket);
      }
      throw err;
    }
  }
}

export interface TaskStepModificationInput {
  stepId: string;
  title?: string;
  description?: string;
  actionType?: string;
  params?: Record<string, unknown>;
  dependsOn?: string[];
}

export function modifyTaskPlan(
  taskId: string,
  updates: {
    goal?: string;
    stepUpdates?: TaskStepModificationInput[];
  },
  auth?: { threadId?: string; callerKey?: string; nowMs?: number },
): TaskPlan {
  ensureStoreInitialized();
  const plan = getTaskPlan(taskId, auth?.threadId, auth?.callerKey);
  if (!plan) {
    throw new TaskAccessDeniedError();
  }
  if (plan.status === 'completed' || plan.status === 'cancelled') {
    throw new TaskStateTransitionError('task', plan.status, 'planning');
  }

  if (!updates || typeof updates !== 'object') {
    throw new TaskValidationError('INVALID_MODIFICATION', 'Modification payload is required.', 400);
  }

  const hasGoalUpdate = updates.goal !== undefined;
  const hasStepUpdates = updates.stepUpdates !== undefined;
  if (!hasGoalUpdate && !hasStepUpdates) {
    throw new TaskValidationError(
      'INVALID_MODIFICATION',
      'Provide a goal update or a non-empty stepUpdates array.',
      400,
    );
  }

  let nextGoal = plan.goal;
  if (hasGoalUpdate) {
    if (typeof updates.goal !== 'string' || !updates.goal.trim()) {
      throw new TaskValidationError('INVALID_GOAL', 'Updated goal must be a non-empty string.', 400);
    }
    if (updates.goal.trim().length > MAX_GOAL_CHARS) {
      throw new TaskValidationError(
        'INVALID_GOAL',
        `Updated goal cannot exceed ${MAX_GOAL_CHARS} characters.`,
        400,
      );
    }
    nextGoal = updates.goal.trim();
  }

  if (hasStepUpdates) {
    if (!Array.isArray(updates.stepUpdates) || updates.stepUpdates.length === 0) {
      throw new TaskValidationError(
        'INVALID_STEP_UPDATES',
        'stepUpdates must be a non-empty array of step modification objects.',
        400,
      );
    }
  }

  // Validate and apply onto a deep candidate copy before mutating live plan or invalidating approvals
  const now = auth?.nowMs ?? Date.now();
  const candidate = clonePlanSnapshot(plan);
  candidate.goal = nextGoal;

  if (Array.isArray(updates.stepUpdates)) {
    for (const upd of updates.stepUpdates) {
      if (!upd || typeof upd !== 'object' || typeof upd.stepId !== 'string' || !upd.stepId.trim()) {
        throw new TaskValidationError(
          'INVALID_STEP_UPDATES',
          'Each stepUpdate entry must include a valid non-empty stepId.',
          400,
        );
      }

      const step = candidate.steps.find((s) => s.id === upd.stepId.trim());
      if (!step) {
        throw new TaskValidationError(
          'STEP_NOT_FOUND',
          `Step "${upd.stepId.trim()}" was not found in task plan.`,
          404,
        );
      }

      if (
        step.status === 'completed' ||
        step.status === 'running' ||
        step.status === 'cancelled' ||
        step.status === 'unknown_outcome'
      ) {
        throw new TaskValidationError(
          'STEP_IMMUTABLE',
          `Cannot modify step "${step.id}" while in "${step.status}" status.`,
          409,
        );
      }

      const hasFieldChange =
        upd.title !== undefined ||
        upd.description !== undefined ||
        upd.actionType !== undefined ||
        upd.params !== undefined ||
        upd.dependsOn !== undefined;
      if (!hasFieldChange) {
        throw new TaskValidationError(
          'INVALID_STEP_UPDATES',
          `No modifiable fields supplied for step "${step.id}".`,
          400,
        );
      }

      if (upd.title !== undefined) {
        if (typeof upd.title !== 'string' || !upd.title.trim()) {
          throw new TaskValidationError(
            'INVALID_STEP_TITLE',
            `Step "${step.id}" title must be a non-empty string.`,
            400,
          );
        }
        if (upd.title.trim().length > MAX_STEP_TITLE_CHARS) {
          throw new TaskValidationError(
            'INVALID_STEP_TITLE',
            `Step "${step.id}" title cannot exceed ${MAX_STEP_TITLE_CHARS} characters.`,
            400,
          );
        }
        step.title = upd.title.trim();
      }

      if (upd.description !== undefined) {
        if (typeof upd.description !== 'string') {
          throw new TaskValidationError(
            'INVALID_STEP_DESCRIPTION',
            `Step "${step.id}" description must be a string.`,
            400,
          );
        }
        if (upd.description.trim().length > MAX_STEP_DESC_CHARS) {
          throw new TaskValidationError(
            'INVALID_STEP_DESCRIPTION',
            `Step "${step.id}" description cannot exceed ${MAX_STEP_DESC_CHARS} characters.`,
            400,
          );
        }
        step.description = upd.description.trim();
      }

      if (upd.actionType !== undefined) {
        if (typeof upd.actionType !== 'string' || upd.actionType.trim().length > MAX_ACTION_TYPE_CHARS) {
          throw new TaskValidationError(
            'INVALID_ACTION_TYPE',
            `Step "${step.id}" actionType must be a string within ${MAX_ACTION_TYPE_CHARS} characters.`,
            400,
          );
        }
        step.actionType = upd.actionType.trim() || 'unknown';
      }

      if (upd.params !== undefined) {
        step.params = validateAndCloneParams(upd.params);
      }

      if (upd.dependsOn !== undefined) {
        if (!Array.isArray(upd.dependsOn)) {
          throw new TaskValidationError(
            'INVALID_DEPENDENCY',
            `Step "${step.id}" dependsOn must be an array of step IDs.`,
            400,
          );
        }
        step.dependsOn = upd.dependsOn.map((d) => (typeof d === 'string' ? d.trim() : String(d ?? '')));
        if (step.dependsOn.length === 0) {
          delete step.dependsOn;
        }
      }

      // Re-classify risk & capability deterministically after modification
      step.risk = classifyStepRisk(step.actionType, step.description, step.title, step.params);
      step.capability = mapStepToCapability(step.actionType, step.title, step.description);
      step.executable = isCapabilityExecutableInV1(step.capability);
      step.maxRetries = step.risk === 'safe' ? MAX_SAFE_STEP_RETRIES : 0;
      delete step.approvalToken;
      delete step.approvalExpiresAt;
      delete step.approvalParamsHash;
      if (step.status === 'waiting_approval') {
        step.status = 'pending';
      }
    }
  }

  // Validate dependency graph after modifications (rejects introduced cycles / missing refs)
  validateTaskDependencies(candidate.steps);

  // Clear stale approval metadata across all steps since planVersion is advancing
  for (const s of candidate.steps) {
    delete s.approvalToken;
    delete s.approvalExpiresAt;
    delete s.approvalParamsHash;
    if (s.status === 'waiting_approval') {
      s.status = 'pending';
    }
  }
  if (candidate.status === 'waiting_approval') {
    candidate.status = 'paused';
    candidate.pauseReason = 'plan_modified_requires_reapproval';
  }

  candidate.capabilityBadges = buildCapabilityBadgesFromSteps(
    candidate.steps,
    candidate.detectedIntent,
    now,
  );
  candidate.planVersion += 1;
  candidate.updatedAt = now;

  // Persist atomically before updating live store and revoking tickets
  persistTaskPlanToDisk(candidate);
  invalidateApprovalsForTask(taskId);
  taskStore.set(taskId, candidate);
  return candidate;
}

// ============================================================================
// SERVER-AUTHORITATIVE SINGLE-USE APPROVAL TICKETS
// ============================================================================

export interface ApprovalAuthOptions {
  callerKey?: string;
  threadId?: string;
  ttlMs?: number;
  nowMs?: number;
}

export function issueApprovalTicket(
  taskId: string,
  stepId: string,
  actionType: string,
  params: unknown,
  options: ApprovalAuthOptions = {},
): { approvalToken: string; expiresAt: number; planVersion: number } {
  ensureStoreInitialized();
  const plan = getTaskPlan(taskId, options.threadId, options.callerKey);
  if (!plan) {
    throw new TaskAccessDeniedError('Task plan not found or access denied.');
  }
  if (plan.status === 'cancelled' || plan.status === 'completed') {
    throw new TaskStateTransitionError('task', plan.status, 'waiting_approval');
  }

  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) {
    throw new TaskValidationError('STEP_NOT_FOUND', 'Step not found in task plan.', 404);
  }
  if (step.status === 'completed' || step.status === 'cancelled' || step.status === 'running') {
    throw new TaskStateTransitionError('step', step.status, 'waiting_approval');
  }
  if (step.status === 'unknown_outcome') {
    throw new TaskValidationError(
      'STEP_UNKNOWN_OUTCOME_UNRECONCILED',
      `Consequential step "${step.id}" has an unknown outcome and must be reconciled first.`,
      409,
    );
  }

  const now = options.nowMs ?? Date.now();
  const ttl = options.ttlMs ?? APPROVAL_TTL_MS;
  const planVersion = plan.planVersion;
  const effectiveActionType = (actionType || step.actionType || 'action').trim();
  const effectiveParams = params !== undefined ? params : step.params;
  const paramsHash = createHash(effectiveParams);
  const approvalToken = `appr_${crypto.randomBytes(16).toString('hex')}`;
  const expiresAt = now + ttl;

  const ticket: ApprovalTicket = {
    approvalToken,
    taskId,
    callerKey: plan.callerKey,
    threadId: plan.threadId,
    planVersion,
    stepId,
    actionType: effectiveActionType,
    paramsHash,
    issuedAt: now,
    expiresAt,
  };

  // Snapshot existing tickets & plan for atomic rollback on storage failure
  const previousTickets = new Map(activeApprovals);
  const previousPlan = clonePlanSnapshot(plan);

  try {
    for (const [token, existing] of activeApprovals.entries()) {
      if (existing.taskId === taskId && existing.stepId === stepId) {
        activeApprovals.delete(token);
      }
    }
    activeApprovals.set(approvalToken, ticket);
    persistApprovalsToDisk();

    step.approvalToken = approvalToken;
    step.approvalExpiresAt = expiresAt;
    step.approvalParamsHash = paramsHash;
    step.status = 'waiting_approval';
    plan.status = 'waiting_approval';
    updateTaskPlan(plan, now);
  } catch (err) {
    activeApprovals.clear();
    for (const [k, v] of previousTickets.entries()) {
      activeApprovals.set(k, v);
    }
    try {
      persistApprovalsToDisk();
    } catch {
      // Best-effort rollback on disk
    }
    taskStore.set(taskId, previousPlan);
    throw err;
  }

  return { approvalToken, expiresAt, planVersion };
}

export function verifyAndConsumeApprovalTicket(
  taskId: string,
  stepId: string,
  actionType: string,
  params: unknown,
  approvalToken: string,
  options: ApprovalAuthOptions = {},
): boolean {
  ensureStoreInitialized();
  const cleanToken = (approvalToken || '').trim();
  // Reject empty or non-server-issued token formats (e.g. passing step.id by mistake)
  if (!cleanToken || !cleanToken.startsWith('appr_')) {
    return false;
  }

  const ticket = activeApprovals.get(cleanToken);
  if (!ticket) return false;

  const now = options.nowMs ?? Date.now();
  if (ticket.expiresAt <= now) {
    activeApprovals.delete(cleanToken);
    try {
      persistApprovalsToDisk();
    } catch {
      // Expiration still rejects even if cleanup write fails
    }
    return false;
  }

  const plan = getTaskPlan(taskId, options.threadId, options.callerKey, now);
  if (!plan) return false;

  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) return false;

  // Prevent duplicate execution of already completed, running, cancelled, or unknown_outcome consequential step
  if (
    step.status === 'completed' ||
    step.status === 'cancelled' ||
    step.status === 'unknown_outcome' ||
    step.status === 'running'
  ) {
    return false;
  }
  const ledgerKey = `${taskId}:${stepId}`;
  const existingLedger = executionLedger.get(ledgerKey);
  if (existingLedger && (existingLedger.status === 'confirmed' || existingLedger.status === 'dispatched')) {
    return false;
  }

  const effectiveActionType = (actionType || step.actionType || 'action').trim();
  const effectiveParams = params !== undefined ? params : step.params;

  if (
    ticket.taskId !== taskId ||
    ticket.stepId !== stepId ||
    ticket.planVersion !== plan.planVersion ||
    ticket.actionType !== effectiveActionType ||
    !timingSafeStringEqual(ticket.paramsHash, createHash(effectiveParams)) ||
    !step.approvalToken ||
    !timingSafeStringEqual(step.approvalToken, cleanToken)
  ) {
    return false;
  }

  const effectiveCaller = (options.callerKey || 'default_caller').trim();
  if (ticket.callerKey !== effectiveCaller) {
    return false;
  }
  if (options.threadId && ticket.threadId !== options.threadId) {
    return false;
  }

  // Consume single-use ticket atomically; fail loud if checkpoint write fails so consequential action never proceeds unpersisted
  const previousPlan = clonePlanSnapshot(plan);
  activeApprovals.delete(cleanToken);
  try {
    persistApprovalsToDisk();
    delete step.approvalToken;
    updateTaskPlan(plan, now);
    return true;
  } catch (err) {
    activeApprovals.set(cleanToken, ticket);
    taskStore.set(taskId, previousPlan);
    throw err;
  }
}

export function requestFreshApproval(
  taskId: string,
  stepId: string,
  actionType: string,
  params: unknown,
  options: ApprovalAuthOptions = {},
): { approvalToken: string; expiresAt: number; planVersion: number } {
  ensureStoreInitialized();
  const plan = getTaskPlan(taskId, options.threadId, options.callerKey);
  if (!plan) {
    throw new TaskAccessDeniedError('Task plan not found or access denied.');
  }
  if (plan.status === 'cancelled' || plan.status === 'completed') {
    throw new TaskStateTransitionError('task', plan.status, 'waiting_approval');
  }
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) {
    throw new TaskValidationError('STEP_NOT_FOUND', 'Step not found in task plan.', 404);
  }
  if (step.status === 'completed' || step.status === 'cancelled' || step.status === 'running') {
    throw new TaskStateTransitionError('step', step.status, 'waiting_approval');
  }
  if (step.status === 'unknown_outcome') {
    throw new TaskValidationError(
      'STEP_UNKNOWN_OUTCOME_UNRECONCILED',
      `Consequential step "${step.id}" has an unknown outcome and must be reconciled first.`,
      409,
    );
  }

  // Increment planVersion to invalidate any stale parameters or prior tickets
  const previousPlan = clonePlanSnapshot(plan);
  plan.planVersion += 1;
  try {
    invalidateApprovalsForTask(taskId, stepId);
    updateTaskPlan(plan, options.nowMs);
    return issueApprovalTicket(taskId, stepId, actionType, params, options);
  } catch (err) {
    taskStore.set(taskId, previousPlan);
    throw err;
  }
}

// ============================================================================
// IDEMPOTENT CONSEQUENTIAL EXECUTION LEDGER & UNKNOWN_OUTCOME RECONCILIATION
// ============================================================================

export function recordConsequentialStepDispatch(
  taskId: string,
  stepId: string,
  options: { callerKey?: string; threadId?: string; nowMs?: number } = {},
): string {
  ensureStoreInitialized();
  const plan = getTaskPlan(taskId, options.threadId, options.callerKey);
  if (!plan) throw new TaskAccessDeniedError();
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) throw new TaskValidationError('STEP_NOT_FOUND', 'Step not found.', 404);

  if (step.risk !== 'consequential') {
    throw new TaskValidationError(
      'STEP_NOT_CONSEQUENTIAL',
      `Step "${stepId}" is not a consequential step.`,
      400,
    );
  }

  const depCheck = getUnsatisfiedDependencies(plan, step);
  if (!depCheck.satisfied) {
    throw new TaskValidationError(
      'DEPENDENCY_NOT_SATISFIED',
      depCheck.reason || `Dependencies for step "${stepId}" are not satisfied.`,
      409,
    );
  }

  const ledgerKey = `${taskId}:${stepId}`;
  const existing = executionLedger.get(ledgerKey);
  if (existing && existing.status === 'confirmed') {
    throw new TaskValidationError(
      'DUPLICATE_CONSEQUENTIAL_EXECUTION',
      `Consequential step "${stepId}" has already been executed and confirmed (receipt: ${existing.receipt}).`,
      409,
    );
  }
  if ((existing && existing.status === 'dispatched') || step.status === 'running') {
    throw new TaskValidationError(
      'CONCURRENT_CONSEQUENTIAL_DISPATCH',
      `Consequential step "${stepId}" is already dispatched and in flight.`,
      409,
    );
  }
  if (step.status === 'unknown_outcome') {
    throw new TaskValidationError(
      'STEP_UNKNOWN_OUTCOME_UNRECONCILED',
      `Consequential step "${stepId}" has an unknown outcome and cannot be re-dispatched before reconciliation.`,
      409,
    );
  }
  if (step.status === 'completed' || step.status === 'cancelled') {
    throw new TaskStateTransitionError('step', step.status, 'running');
  }

  const now = options.nowMs ?? Date.now();
  const attemptId = `att_${crypto.randomBytes(16).toString('hex')}`;
  const record: ConsequentialExecutionRecord = {
    key: ledgerKey,
    taskId,
    stepId,
    callerKey: plan.callerKey,
    threadId: plan.threadId,
    attemptId,
    actionType: step.actionType,
    paramsHash: createHash(step.params),
    status: 'dispatched',
    dispatchedAt: now,
  };

  const previousLedger = existing ? { ...existing } : undefined;
  const previousPlan = clonePlanSnapshot(plan);

  try {
    executionLedger.set(ledgerKey, record);
    persistLedgerToDisk();

    assertValidStepTransition(step.status, 'running');
    step.dispatchedAttemptId = attemptId;
    step.dispatchedAt = now;
    step.status = 'running';
    updateTaskPlan(plan, now);
    return attemptId;
  } catch (err) {
    if (previousLedger) {
      executionLedger.set(ledgerKey, previousLedger);
    } else {
      executionLedger.delete(ledgerKey);
    }
    try {
      persistLedgerToDisk();
    } catch {
      // Best-effort disk rollback
    }
    taskStore.set(taskId, previousPlan);
    throw err;
  }
}

export function confirmConsequentialStepExecution(
  taskId: string,
  stepId: string,
  attemptId: string,
  resultText: string,
  options: { callerKey?: string; threadId?: string; nowMs?: number } = {},
): string {
  ensureStoreInitialized();
  const plan =
    options.callerKey !== undefined || options.threadId !== undefined
      ? getTaskPlan(taskId, options.threadId, options.callerKey)
      : taskStore.get(taskId) ?? null;
  if (!plan) throw new TaskAccessDeniedError();
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) throw new TaskValidationError('STEP_NOT_FOUND', 'Step not found.', 404);

  const cleanAttemptId = (attemptId || '').trim();
  if (!cleanAttemptId) {
    throw new TaskValidationError(
      'INVALID_EXECUTION_CONFIRMATION',
      'A valid attemptId is required to confirm consequential step execution.',
      409,
    );
  }

  if (step.status !== 'running') {
    throw new TaskValidationError(
      'INVALID_EXECUTION_CONFIRMATION',
      `Cannot confirm step "${stepId}" because its current status is "${step.status}" (expected "running").`,
      409,
    );
  }

  const ledgerKey = `${taskId}:${stepId}`;
  const existingLedger = executionLedger.get(ledgerKey);
  if (!existingLedger) {
    throw new TaskValidationError(
      'INVALID_EXECUTION_CONFIRMATION',
      `No dispatched execution record found in ledger for step "${stepId}".`,
      409,
    );
  }
  if (existingLedger.status === 'confirmed') {
    throw new TaskValidationError(
      'DUPLICATE_CONSEQUENTIAL_EXECUTION',
      `Consequential step "${stepId}" has already been confirmed.`,
      409,
    );
  }
  if (existingLedger.status !== 'dispatched') {
    throw new TaskValidationError(
      'INVALID_EXECUTION_CONFIRMATION',
      `Execution record for step "${stepId}" is in "${existingLedger.status}" status and cannot be confirmed.`,
      409,
    );
  }

  const expectedParamsHash = createHash(step.params);
  if (
    existingLedger.taskId !== taskId ||
    existingLedger.stepId !== stepId ||
    existingLedger.callerKey !== plan.callerKey ||
    existingLedger.threadId !== plan.threadId ||
    existingLedger.attemptId !== cleanAttemptId ||
    step.dispatchedAttemptId !== cleanAttemptId ||
    existingLedger.actionType !== step.actionType ||
    !timingSafeStringEqual(existingLedger.paramsHash, expectedParamsHash)
  ) {
    throw new TaskValidationError(
      'INVALID_EXECUTION_CONFIRMATION',
      `Execution confirmation rejected: attemptId, caller/thread, actionType, or paramsHash does not match the dispatched ledger record.`,
      409,
    );
  }

  const now = options.nowMs ?? Date.now();
  const receipt = `rcpt_${crypto.randomBytes(16).toString('hex')}`;

  const previousLedger = { ...existingLedger };
  const previousPlan = clonePlanSnapshot(plan);

  try {
    executionLedger.set(ledgerKey, {
      ...existingLedger,
      status: 'confirmed',
      receipt,
      confirmedAt: now,
    });
    persistLedgerToDisk();

    assertValidStepTransition(step.status, 'completed');
    step.status = 'completed';
    step.result = resultText;
    step.completedAt = now;
    step.executionReceipt = receipt;
    delete step.error;
    updateTaskPlan(plan, now);
    return receipt;
  } catch (err) {
    executionLedger.set(ledgerKey, previousLedger);
    try {
      persistLedgerToDisk();
    } catch {
      // Best-effort rollback
    }
    taskStore.set(taskId, previousPlan);
    throw err;
  }
}

export function hasConfirmedConsequentialExecution(taskId: string, stepId: string): boolean {
  ensureStoreInitialized();
  const rec = executionLedger.get(`${taskId}:${stepId}`);
  return Boolean(rec && rec.status === 'confirmed');
}

export function setStepUnknownOutcome(
  taskId: string,
  stepId: string,
  errorMsg: string,
  options: { callerKey?: string; threadId?: string; nowMs?: number } = {},
): TaskPlan | null {
  ensureStoreInitialized();
  const plan = getTaskPlan(taskId, options.threadId, options.callerKey);
  if (!plan) return null;
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) return null;

  const previousPlan = clonePlanSnapshot(plan);
  try {
    step.status = 'unknown_outcome';
    step.error = errorMsg;
    plan.status = 'paused';
    plan.pauseReason = 'unknown_outcome_requires_reconciliation';
    return updateTaskPlan(plan, options.nowMs);
  } catch (err) {
    taskStore.set(taskId, previousPlan);
    throw err;
  }
}

export interface OutcomeVerificationEvidence {
  /** Server-side verification probe callback (never a client-supplied boolean). */
  verificationProbe?: (step: TaskStep, plan: TaskPlan) => {
    verified: boolean;
    outcome: 'success' | 'failed';
    receipt?: string;
    details?: string;
  };
  /** Execution receipt previously issued by the server ledger. */
  executionReceipt?: string;
  callerKey?: string;
  threadId?: string;
  nowMs?: number;
}

/**
 * Reconciles an interrupted consequential step in `unknown_outcome` state.
 *
 * CRITICAL SAFETY INVARIANT:
 * Never accepts an unverified claim or client boolean that a consequential operation succeeded.
 * To transition `unknown_outcome -> completed`, the server must verify EITHER:
 * 1. A confirmed execution record in the server's `executionLedger` strictly matching
 *    taskId, stepId, callerKey, threadId, actionType, paramsHash, and (if provided) exact receipt, OR
 * 2. A genuine server-side `verificationProbe` function returning `{ verified: true, outcome: 'success' }`.
 */
export function reconcileUnknownOutcome(
  taskId: string,
  stepId: string,
  outcome: 'success' | 'failed',
  details?: string,
  evidence: OutcomeVerificationEvidence = {},
): TaskPlan | null {
  ensureStoreInitialized();
  const plan = getTaskPlan(taskId, evidence.threadId, evidence.callerKey);
  if (!plan) return null;
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step || step.status !== 'unknown_outcome') return null;

  if (outcome !== 'success' && outcome !== 'failed') {
    throw new TaskValidationError(
      'INVALID_RECONCILIATION_OUTCOME',
      'Reconciliation outcome must be "success" or "failed".',
      400,
    );
  }

  // Reject any non-function verificationProbe (such as a client-supplied boolean `true`)
  if (evidence.verificationProbe !== undefined && typeof evidence.verificationProbe !== 'function') {
    throw new TaskValidationError(
      'INVALID_VERIFICATION_PROBE',
      'Client-supplied verificationProbe flags are not accepted; server-side verification is required.',
      400,
    );
  }

  const now = evidence.nowMs ?? Date.now();
  const ledgerKey = `${taskId}:${stepId}`;
  const ledgerEntry = executionLedger.get(ledgerKey);
  const expectedParamsHash = createHash(step.params);

  const previousPlan = clonePlanSnapshot(plan);
  const previousLedger = ledgerEntry ? { ...ledgerEntry } : undefined;

  try {
    if (outcome === 'success') {
      const providedReceipt =
        typeof evidence.executionReceipt === 'string' && evidence.executionReceipt.trim()
          ? evidence.executionReceipt.trim()
          : undefined;

      const ledgerMatchesStep = Boolean(
        ledgerEntry &&
          ledgerEntry.status === 'confirmed' &&
          ledgerEntry.taskId === taskId &&
          ledgerEntry.stepId === stepId &&
          ledgerEntry.callerKey === plan.callerKey &&
          ledgerEntry.threadId === plan.threadId &&
          ledgerEntry.actionType === step.actionType &&
          timingSafeStringEqual(ledgerEntry.paramsHash, expectedParamsHash) &&
          typeof ledgerEntry.receipt === 'string' &&
          ledgerEntry.receipt.startsWith('rcpt_'),
      );

      const ledgerConfirmed = Boolean(
        ledgerMatchesStep &&
          (!providedReceipt ||
            (ledgerEntry?.receipt && timingSafeStringEqual(ledgerEntry.receipt, providedReceipt))),
      );

      // If caller explicitly supplied a receipt that does NOT match the confirmed ledger entry, reject immediately
      if (providedReceipt && !ledgerConfirmed) {
        throw new TaskValidationError(
          'UNVERIFIED_OUTCOME_SUCCESS',
          'Provided execution receipt does not match a confirmed server ledger record for this step.',
          409,
        );
      }

      const probeResult =
        typeof evidence.verificationProbe === 'function'
          ? evidence.verificationProbe(step, plan)
          : null;
      const probeConfirmed = Boolean(
        probeResult && probeResult.verified === true && probeResult.outcome === 'success',
      );

      if (!ledgerConfirmed && !probeConfirmed) {
        throw new TaskValidationError(
          'UNVERIFIED_OUTCOME_SUCCESS',
          'Cannot reconcile unknown_outcome step as completed without verifiable server-side execution evidence.',
          409,
        );
      }

      assertValidStepTransition(step.status, 'completed');
      const receipt =
        (ledgerConfirmed ? ledgerEntry?.receipt : undefined) ||
        probeResult?.receipt ||
        `rcpt_verified_${crypto.randomBytes(12).toString('hex')}`;

      executionLedger.set(ledgerKey, {
        key: ledgerKey,
        taskId,
        stepId,
        callerKey: plan.callerKey,
        threadId: plan.threadId,
        attemptId: step.dispatchedAttemptId || ledgerEntry?.attemptId || 'reconciled_attempt',
        actionType: step.actionType,
        paramsHash: expectedParamsHash,
        status: 'confirmed',
        receipt,
        dispatchedAt: step.dispatchedAt ?? ledgerEntry?.dispatchedAt ?? now,
        confirmedAt: now,
      });
      persistLedgerToDisk();

      step.status = 'completed';
      step.result =
        probeResult?.details ||
        details ||
        `Verified and reconciled via ${ledgerConfirmed ? 'server execution ledger' : 'state verification probe'}.`;
      step.completedAt = now;
      step.executionReceipt = receipt;
      step.reconciledBy = ledgerConfirmed ? 'server_ledger' : 'state_probe';
      delete step.error;
    } else {
      assertValidStepTransition(step.status, 'failed');
      if (ledgerEntry) {
        executionLedger.set(ledgerKey, {
          ...ledgerEntry,
          status: 'failed',
        });
        persistLedgerToDisk();
      }
      step.status = 'failed';
      step.error =
        details || 'Consequential operation outcome could not be verified and was marked failed.';
      step.reconciledBy = 'manual_failure_ack';
    }

    const hasRemainingUnknown = plan.steps.some((s) => s.status === 'unknown_outcome');
    const allCompleted = plan.steps.every((s) => s.status === 'completed');

    if (allCompleted) {
      delete plan.pauseReason;
      plan.status = 'completed';
      plan.completionReport = buildTaskCompletionReport(plan, now);
    } else if (hasRemainingUnknown) {
      plan.status = 'paused';
      plan.pauseReason = 'unknown_outcome_requires_reconciliation';
    } else if (outcome === 'failed') {
      delete plan.pauseReason;
      plan.status = 'paused';
      plan.pauseReason = 'step_reconciled_failed';
      plan.completionReport = buildTaskCompletionReport(plan, now);
    } else {
      delete plan.pauseReason;
      plan.status = 'paused';
      plan.pauseReason = 'reconciled_ready_to_resume';
    }

    return updateTaskPlan(plan, now);
  } catch (err) {
    if (previousLedger) {
      executionLedger.set(ledgerKey, previousLedger);
    } else {
      executionLedger.delete(ledgerKey);
    }
    try {
      persistLedgerToDisk();
    } catch {
      // Best-effort disk rollback
    }
    taskStore.set(taskId, previousPlan);
    throw err;
  }
}

export function buildTaskCompletionReport(plan: TaskPlan, nowMs = Date.now()): TaskCompletionReport {
  const completedStepsList = plan.steps.filter((s) => s.status === 'completed');
  const failedStepsList = plan.steps.filter((s) => s.status === 'failed');
  const unknownStepsList = plan.steps.filter((s) => s.status === 'unknown_outcome');
  const remainingStepsList = plan.steps.filter(
    (s) => s.status === 'pending' || s.status === 'waiting_approval' || s.status === 'paused',
  );

  const accomplished = completedStepsList.map(
    (s) => `${s.title}${s.result ? `: ${s.result.slice(0, 160)}` : ''}`,
  );
  const outputsProduced = completedStepsList
    .filter((s) => Boolean(s.result))
    .map((s) => `${s.title}: ${s.result!.slice(0, 240)}`);
  const failures = [...failedStepsList, ...unknownStepsList].map(
    (s) => `${s.title} (${s.status}): ${s.error || 'Failed'}`,
  );
  const remainingWork = remainingStepsList.map((s) => {
    const depCheck = getUnsatisfiedDependencies(plan, s);
    return depCheck.reason ? `${s.title} (${s.status} — ${depCheck.reason})` : `${s.title} (${s.status})`;
  });

  const totalSteps = plan.steps.length;
  const summaryParts = [
    `${completedStepsList.length}/${totalSteps} steps completed`,
    failedStepsList.length > 0 ? `${failedStepsList.length} failed` : '',
    unknownStepsList.length > 0 ? `${unknownStepsList.length} unknown outcome` : '',
    remainingStepsList.length > 0 ? `${remainingStepsList.length} remaining` : '',
  ].filter(Boolean);

  return {
    taskId: plan.taskId,
    goal: plan.goal,
    status: plan.status,
    completedSteps: completedStepsList.length,
    failedSteps: failedStepsList.length,
    unknownOutcomeSteps: unknownStepsList.length,
    pendingSteps: remainingStepsList.length,
    totalSteps,
    summary: `${summaryParts.join(', ')}.`,
    accomplished,
    outputsProduced,
    failures,
    remainingWork,
    completedAt: nowMs,
  };
}

export function resetTaskStoreForTesting(options?: { keepDiskFiles?: boolean }): void {
  taskStore.clear();
  activeApprovals.clear();
  executionLedger.clear();

  if (!options?.keepDiskFiles) {
    try {
      if (fs.existsSync(taskCheckpointDir)) {
        for (const file of fs.readdirSync(taskCheckpointDir)) {
          if (
            file.endsWith('.task.json') ||
            file.includes('.corrupt.') ||
            file === '_approvals.json' ||
            file === '_execution_ledger.json'
          ) {
            try {
              fs.unlinkSync(path.resolve(taskCheckpointDir, file));
            } catch {
              // ignore
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }
  isLoadedFromDisk = true;
}

export async function hydrateTaskStoreForCallerFromCloud(callerKey: string): Promise<void> {
  const data = await loadTaskEnvelopeCloud<{
    tasks?: Record<string, TaskPlan>;
    approvals?: ApprovalTicket[];
    ledger?: ConsequentialExecutionRecord[];
  }>(callerKey);
  if (!data) return;
  if (data.tasks) {
    for (const [taskId, plan] of Object.entries(data.tasks)) {
      if (plan && typeof plan === 'object' && plan.taskId) {
        taskStore.set(taskId, plan as TaskPlan);
      }
    }
  }
  if (Array.isArray(data.approvals)) {
    for (const appr of data.approvals) {
      if (appr && appr.approvalToken) {
        activeApprovals.set(appr.approvalToken, appr);
      }
    }
  }
  if (Array.isArray(data.ledger)) {
    for (const entry of data.ledger) {
      if (entry && entry.key) {
        executionLedger.set(entry.key, entry);
      }
    }
  }
}

export async function persistTaskStoreForCallerToCloud(callerKey: string): Promise<void> {
  const tasksObj: Record<string, TaskPlan> = {};
  for (const [taskId, plan] of taskStore.entries()) {
    if (plan.callerKey === callerKey) {
      tasksObj[taskId] = plan;
    }
  }
  const approvalsArr = Array.from(activeApprovals.values()).filter(
    (a) => a.callerKey === callerKey,
  );
  const ledgerArr = Array.from(executionLedger.values()).filter(
    (l) => l.callerKey === callerKey,
  );

  await saveTaskEnvelopeCloud(callerKey, {
    tasks: tasksObj,
    approvals: approvalsArr,
    ledger: ledgerArr,
  });
}
