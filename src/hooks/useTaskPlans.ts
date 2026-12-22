import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  fetchThreadTaskPlans,
  mergeHydratedTaskPlans,
  normalizeTaskPlan,
} from '../lib/debateSse';
import type { TaskPlanUI } from '../types/ultron';
import { buildAuthApiHeaders } from '../lib/storage';

export { mergeHydratedTaskPlans, fetchThreadTaskPlans };

export interface UseTaskPlansParams {
  user: User | null;
  activeThreadId: string | null;
  onSyncStreamingTaskPlan?: (plan: TaskPlanUI) => void;
}

/**
 * Fetches persisted caller-scoped task plans for a given thread via GET /api/tasks?threadId=...
 */
export async function hydrateThreadTaskPlans(params: {
  threadId: string;
  user: User | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  headersOverride?: Record<string, string>;
}): Promise<TaskPlanUI[]> {
  const cleanThreadId = params.threadId.trim();
  if (!cleanThreadId) return [];

  const authHeaders = params.headersOverride ?? (await buildAuthApiHeaders(params.user));
  return fetchThreadTaskPlans({
    threadId: cleanThreadId,
    headers: authHeaders,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });
}

export function useTaskPlans({
  user,
  activeThreadId,
  onSyncStreamingTaskPlan,
}: UseTaskPlansParams) {
  const [enableTaskPlanning, setEnableTaskPlanning] = useState<boolean>(false);
  const [taskPlansById, setTaskPlansById] = useState<Record<string, TaskPlanUI>>({});
  const [isHydratingTaskPlans, setIsHydratingTaskPlans] = useState<boolean>(false);
  const [taskPlansSyncError, setTaskPlansSyncError] = useState<string | null>(null);
  const [hydrationRetryCount, setHydrationRetryCount] = useState(0);

  const authKey = user?.uid ?? 'guest';
  const prevAuthKeyRef = useRef<string>(authKey);
  const hydrationGenRef = useRef<number>(0);
  const retryHydrateTaskPlans = useCallback(() => {
    setHydrationRetryCount((count) => count + 1);
  }, []);

  // Clear stale task plan state whenever the authenticated caller identity changes (sign-in, sign-out, account switch)
  useEffect(() => {
    if (prevAuthKeyRef.current !== authKey) {
      prevAuthKeyRef.current = authKey;
      hydrationGenRef.current += 1;
      setTaskPlansById({});
    }
  }, [authKey]);

  // Hydrate persisted task plans from server whenever activeThreadId or caller identity changes
  useEffect(() => {
    const cleanThreadId = (activeThreadId || '').trim();
    const generation = ++hydrationGenRef.current;

    if (!cleanThreadId || !user) {
      setIsHydratingTaskPlans(false);
      setTaskPlansSyncError(null);
      return;
    }

    const controller = new AbortController();
    setIsHydratingTaskPlans(true);
    setTaskPlansSyncError(null);

    void (async () => {
      try {
        const hydrated = await hydrateThreadTaskPlans({
          threadId: cleanThreadId,
          user,
          signal: controller.signal,
        });
        if (controller.signal.aborted || hydrationGenRef.current !== generation) {
          return;
        }
        setTaskPlansById((prev) => mergeHydratedTaskPlans(prev, hydrated, cleanThreadId));
      } catch (error) {
        if (controller.signal.aborted || hydrationGenRef.current !== generation) return;
        setTaskPlansSyncError(
          error instanceof Error ? error.message : 'Task plans could not be synchronized.',
        );
      } finally {
        if (!controller.signal.aborted && hydrationGenRef.current === generation) {
          setIsHydratingTaskPlans(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [activeThreadId, authKey, hydrationRetryCount, user]);

  const activeThreadTaskPlans = useMemo(() => {
    const cleanThreadId = (activeThreadId || '').trim();
    if (!cleanThreadId) return [];
    return Object.values(taskPlansById)
      .filter((plan) => !plan.threadId || plan.threadId === cleanThreadId)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [taskPlansById, activeThreadId]);

  const syncUpdatedTaskPlan = useCallback(
    (updatedRaw: unknown) => {
      const normalized = normalizeTaskPlan(updatedRaw);
      if (!normalized) return;
      setTaskPlansById((prev) => ({
        ...prev,
        [normalized.taskId]: normalized,
      }));
      onSyncStreamingTaskPlan?.(normalized);
    },
    [onSyncStreamingTaskPlan],
  );

  const resolveTaskThreadId = useCallback(
    (taskId: string): string => {
      const existing = taskPlansById[taskId];
      if (existing?.threadId) return existing.threadId;
      return activeThreadId || 'default_thread';
    },
    [taskPlansById, activeThreadId],
  );

  const handleApproveTaskStep = useCallback(
    async (
      taskId: string,
      stepId: string,
      actionType: string,
      params: Record<string, unknown>,
      approvalToken: string,
    ) => {
      const threadId = resolveTaskThreadId(taskId);
      const authHeaders = await buildAuthApiHeaders(user);
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          threadId,
          stepId,
          actionType,
          params,
          approvalToken,
          continueBatch: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
        throw new Error(
          res.status === 401
            ? 'Sign in with Google to manage task plans.'
            : typeof data.error === 'string'
              ? data.error
              : 'Approval failed.',
        );
      }
      if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
    },
    [resolveTaskThreadId, user, syncUpdatedTaskPlan],
  );

  const handleRequestFreshTaskApproval = useCallback(
    async (
      taskId: string,
      stepId: string,
      actionType: string,
      params: Record<string, unknown>,
    ) => {
      const threadId = resolveTaskThreadId(taskId);
      const authHeaders = await buildAuthApiHeaders(user);
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/refresh-approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          threadId,
          stepId,
          actionType,
          params,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? 'Sign in with Google to manage task plans.'
            : typeof data.error === 'string'
              ? data.error
              : 'Could not refresh approval token.',
        );
      }
      if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
    },
    [resolveTaskThreadId, user, syncUpdatedTaskPlan],
  );

  const handleReconcileTaskStep = useCallback(
    async (
      taskId: string,
      stepId: string,
      outcome: 'success' | 'failed',
      details?: string,
      evidence?: { executionReceipt?: string },
    ) => {
      const threadId = resolveTaskThreadId(taskId);
      const authHeaders = await buildAuthApiHeaders(user);
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          threadId,
          stepId,
          outcome,
          details,
          ...(evidence?.executionReceipt ? { executionReceipt: evidence.executionReceipt } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? 'Sign in with Google to manage task plans.'
            : typeof data.error === 'string'
              ? data.error
              : 'Outcome reconciliation rejected.',
        );
      }
      if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
    },
    [resolveTaskThreadId, user, syncUpdatedTaskPlan],
  );

  const handleCancelTask = useCallback(
    async (taskId: string) => {
      const threadId = resolveTaskThreadId(taskId);
      const authHeaders = await buildAuthApiHeaders(user);
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ threadId, reason: 'Cancelled by user' }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? 'Sign in with Google to manage task plans.'
            : typeof data.error === 'string'
              ? data.error
              : 'Could not cancel task.',
        );
      }
      if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
    },
    [resolveTaskThreadId, user, syncUpdatedTaskPlan],
  );

  const handlePauseTask = useCallback(
    async (taskId: string) => {
      const threadId = resolveTaskThreadId(taskId);
      const authHeaders = await buildAuthApiHeaders(user);
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/pause`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ threadId, reason: 'Paused by user' }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? 'Sign in with Google to manage task plans.'
            : typeof data.error === 'string'
              ? data.error
              : 'Could not pause task.',
        );
      }
      if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
    },
    [resolveTaskThreadId, user, syncUpdatedTaskPlan],
  );

  const handleResumeTask = useCallback(
    async (taskId: string) => {
      const threadId = resolveTaskThreadId(taskId);
      const authHeaders = await buildAuthApiHeaders(user);
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ threadId }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? 'Sign in with Google to manage task plans.'
            : typeof data.error === 'string'
              ? data.error
              : 'Could not resume task.',
        );
      }
      if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
    },
    [resolveTaskThreadId, user, syncUpdatedTaskPlan],
  );

  const handleModifyTaskStep = useCallback(
    async (
      taskId: string,
      stepId: string,
      updates: {
        title?: string;
        description?: string;
        actionType?: string;
        params?: Record<string, unknown>;
        dependsOn?: string[];
      },
    ) => {
      const threadId = resolveTaskThreadId(taskId);
      const authHeaders = await buildAuthApiHeaders(user);
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/modify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          threadId,
          stepUpdates: [
            {
              stepId,
              ...updates,
            },
          ],
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? 'Sign in with Google to manage task plans.'
            : typeof data.error === 'string'
              ? data.error
              : 'Could not modify step.',
        );
      }
      if (data.taskPlan) syncUpdatedTaskPlan(data.taskPlan);
    },
    [resolveTaskThreadId, user, syncUpdatedTaskPlan],
  );

  return {
    enableTaskPlanning,
    setEnableTaskPlanning,
    taskPlansById,
    setTaskPlansById,
    activeThreadTaskPlans,
    isHydratingTaskPlans,
    taskPlansSyncError,
    retryHydrateTaskPlans,
    syncUpdatedTaskPlan,
    handleApproveTaskStep,
    handleRequestFreshTaskApproval,
    handleReconcileTaskStep,
    handleCancelTask,
    handlePauseTask,
    handleResumeTask,
    handleModifyTaskStep,
  };
}
