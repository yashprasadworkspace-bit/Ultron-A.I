import React, { useState } from 'react';
import type { CapabilityBadgeUI, TaskPlanUI, TaskStepUI } from '../types/ultron';

export type { CapabilityBadgeUI, TaskPlanUI, TaskStepUI };

export interface TaskExecutionPanelProps {
  plan: TaskPlanUI;
  capabilityBadges?: CapabilityBadgeUI[];
  onApproveStep: (
    taskId: string,
    stepId: string,
    actionType: string,
    params: Record<string, unknown>,
    token: string,
  ) => Promise<void>;
  onRequestFreshApproval: (
    taskId: string,
    stepId: string,
    actionType: string,
    params: Record<string, unknown>,
  ) => Promise<void>;
  onReconcile: (
    taskId: string,
    stepId: string,
    outcome: 'success' | 'failed',
    details?: string,
    evidence?: { executionReceipt?: string },
  ) => Promise<void>;
  onCancelTask: (taskId: string) => Promise<void> | void;
  onPauseTask?: (taskId: string) => Promise<void>;
  onResumeTask?: (taskId: string) => Promise<void>;
  onModifyStep?: (
    taskId: string,
    stepId: string,
    updates: {
      title?: string;
      description?: string;
      actionType?: string;
      params?: Record<string, unknown>;
    },
  ) => Promise<void>;
}

interface StatusToneStyle {
  backgroundColor: string;
  borderColor: string;
  color: string;
  pulse?: boolean;
}

function getStatusTone(status: TaskStepUI['status'] | TaskPlanUI['status']): StatusToneStyle {
  switch (status) {
    case 'completed':
      return {
        backgroundColor: 'rgba(16, 185, 129, 0.12)',
        borderColor: 'rgba(16, 185, 129, 0.34)',
        color: '#10B981',
      };
    case 'running':
      return {
        backgroundColor: 'rgba(14, 165, 233, 0.12)',
        borderColor: 'rgba(14, 165, 233, 0.38)',
        color: '#0EA5E9',
        pulse: true,
      };
    case 'waiting_approval':
      return {
        backgroundColor: 'rgba(245, 158, 11, 0.14)',
        borderColor: 'rgba(245, 158, 11, 0.4)',
        color: '#D97706',
      };
    case 'unknown_outcome':
      return {
        backgroundColor: 'rgba(244, 63, 94, 0.14)',
        borderColor: 'rgba(244, 63, 94, 0.42)',
        color: '#E11D48',
      };
    case 'failed':
      return {
        backgroundColor: 'rgba(239, 68, 68, 0.12)',
        borderColor: 'rgba(239, 68, 68, 0.36)',
        color: '#EF4444',
      };
    case 'paused':
      return {
        backgroundColor: 'rgba(234, 179, 8, 0.12)',
        borderColor: 'rgba(234, 179, 8, 0.38)',
        color: '#CA8A04',
      };
    case 'cancelled':
    default:
      return {
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-muted)',
      };
  }
}

export const TaskExecutionPanel: React.FC<TaskExecutionPanelProps> = ({
  plan,
  capabilityBadges,
  onApproveStep,
  onRequestFreshApproval,
  onReconcile,
  onCancelTask,
  onPauseTask,
  onResumeTask,
  onModifyStep,
}) => {
  const [busyStepId, setBusyStepId] = useState<string | null>(null);
  const [busyPlanAction, setBusyPlanAction] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');

  const badges = capabilityBadges ?? plan.capabilityBadges ?? [];
  const isTerminal =
    plan.status === 'completed' || plan.status === 'failed' || plan.status === 'cancelled';
  const planTone = getStatusTone(plan.status);

  const handlePlanAction = async (label: string, fn: () => Promise<void> | void) => {
    setPanelError(null);
    setBusyPlanAction(label);
    try {
      await fn();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Task operation failed.');
    } finally {
      setBusyPlanAction(null);
    }
  };

  const handleStepAction = async (stepId: string, fn: () => Promise<void>) => {
    setPanelError(null);
    setBusyStepId(stepId);
    try {
      await fn();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Step operation failed.');
    } finally {
      setBusyStepId(null);
    }
  };

  return (
    <section
      data-testid="task-execution-panel"
      aria-label="Adaptive Task Execution"
      className="my-4 rounded-2xl border p-4 sm:p-5 ultron-studio-card backdrop-blur-md"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Header & Lifecycle Controls */}
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 border-b pb-3.5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em]"
              style={{ color: 'var(--accent-primary)' }}
            >
              Adaptive Task Execution
            </span>
            {typeof plan.planVersion === 'number' && (
              <span
                className="text-[10.5px] font-mono tabular-nums"
                style={{ color: 'var(--text-muted)' }}
              >
                v{plan.planVersion}
              </span>
            )}
          </div>
          <h3
            className="mt-0.5 font-display text-sm sm:text-[15px] font-semibold truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            {plan.goal}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`text-[11px] px-2.5 py-1 rounded-lg border font-mono font-medium ${
              planTone.pulse ? 'animate-pulse' : ''
            }`}
            style={{
              backgroundColor: planTone.backgroundColor,
              borderColor: planTone.borderColor,
              color: planTone.color,
            }}
          >
            {plan.status.replace('_', ' ')}
          </span>

          {onPauseTask && (plan.status === 'running' || plan.status === 'planning') && (
            <button
              type="button"
              disabled={Boolean(busyPlanAction)}
              onClick={() => void handlePlanAction('pause', () => onPauseTask(plan.taskId))}
              className="min-h-[36px] sm:min-h-[30px] text-xs font-medium px-2.5 py-1 rounded-lg border transition-colors disabled:opacity-50 cursor-pointer touch-manipulation"
              style={{
                backgroundColor: 'rgba(234, 179, 8, 0.12)',
                borderColor: 'rgba(234, 179, 8, 0.34)',
                color: '#CA8A04',
              }}
            >
              Pause
            </button>
          )}

          {onResumeTask && plan.status === 'paused' && (
            <button
              type="button"
              disabled={Boolean(busyPlanAction)}
              onClick={() => void handlePlanAction('resume', () => onResumeTask(plan.taskId))}
              className="min-h-[36px] sm:min-h-[30px] text-xs font-medium px-2.5 py-1 rounded-lg border transition-colors disabled:opacity-50 cursor-pointer touch-manipulation"
              style={{
                backgroundColor: 'rgba(16, 185, 129, 0.14)',
                borderColor: 'rgba(16, 185, 129, 0.36)',
                color: '#10B981',
              }}
            >
              Resume
            </button>
          )}

          {!isTerminal && (
            <button
              type="button"
              disabled={Boolean(busyPlanAction)}
              onClick={() => void handlePlanAction('cancel', () => onCancelTask(plan.taskId))}
              className="min-h-[36px] sm:min-h-[30px] text-xs font-medium px-2.5 py-1 rounded-lg border transition-colors disabled:opacity-50 cursor-pointer touch-manipulation hover:border-red-500/40 hover:text-red-500"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      {/* Active Capability Badges */}
      {badges.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {badges.map((b) => (
            <span
              key={b.capability}
              title={b.reason || b.label}
              className="text-[11px] px-2 py-0.5 rounded-md border font-medium"
              style={
                !b.supported
                  ? {
                      borderColor: 'rgba(239, 68, 68, 0.35)',
                      backgroundColor: 'rgba(239, 68, 68, 0.1)',
                      color: '#EF4444',
                    }
                  : b.active
                    ? {
                        borderColor: 'var(--accent-border)',
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-primary)',
                      }
                    : {
                        borderColor: 'var(--border-subtle)',
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-muted)',
                      }
              }
            >
              {b.label}
              {!b.supported ? ' (Unsupported)' : ''}
            </span>
          ))}
        </div>
      )}

      {plan.pauseReason && plan.status === 'paused' && (
        <div
          className="mt-3 rounded-xl border px-3 py-2 text-xs"
          style={{
            borderColor: 'rgba(234, 179, 8, 0.36)',
            backgroundColor: 'rgba(234, 179, 8, 0.1)',
            color: '#CA8A04',
          }}
        >
          Paused: {plan.pauseReason}
        </div>
      )}

      {panelError && (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs"
          style={{
            borderColor: 'rgba(239, 68, 68, 0.36)',
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            color: '#EF4444',
          }}
        >
          <span>{panelError}</span>
          <button
            type="button"
            onClick={() => setPanelError(null)}
            className="text-[11px] font-medium underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Steps Timeline */}
      <div className="mt-4 space-y-2.5">
        {plan.steps.map((step, idx) => {
          const isStepBusy = busyStepId === step.id;
          const isEditing = editingStepId === step.id;
          const stepTone = getStatusTone(step.status);
          const canModify =
            Boolean(onModifyStep) &&
            !isTerminal &&
            (step.status === 'pending' ||
              step.status === 'waiting_approval' ||
              step.status === 'paused');
          const hasValidToken =
            typeof step.approvalToken === 'string' && step.approvalToken.startsWith('appr_');

          const stepContainerBorder =
            step.status === 'running'
              ? 'rgba(14, 165, 233, 0.42)'
              : step.status === 'waiting_approval'
                ? 'rgba(245, 158, 11, 0.45)'
                : step.status === 'unknown_outcome'
                  ? 'rgba(244, 63, 94, 0.45)'
                  : 'var(--border-subtle)';

          const stepContainerBg =
            step.status === 'running'
              ? 'rgba(14, 165, 233, 0.06)'
              : step.status === 'waiting_approval'
                ? 'rgba(245, 158, 11, 0.06)'
                : step.status === 'unknown_outcome'
                  ? 'rgba(244, 63, 94, 0.06)'
                  : 'var(--bg-elevated)';

          return (
            <div
              key={step.id}
              className="rounded-xl border p-3.5 transition-colors"
              style={{
                borderColor: stepContainerBorder,
                backgroundColor: stepContainerBg,
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span
                    className="text-xs font-mono tabular-nums"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span
                    className="text-sm font-medium"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {step.title}
                  </span>
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded-md border uppercase font-mono tracking-wider"
                    style={
                      step.risk === 'consequential'
                        ? {
                            backgroundColor: 'rgba(245, 158, 11, 0.12)',
                            borderColor: 'rgba(245, 158, 11, 0.34)',
                            color: '#D97706',
                          }
                        : {
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-muted)',
                          }
                    }
                  >
                    {step.risk}
                  </span>
                  {step.actionType && (
                    <span
                      className="text-[10.5px] font-mono"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      [{step.actionType}]
                    </span>
                  )}
                  {step.executable === false && (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded-md border uppercase font-mono tracking-wider"
                      style={{
                        backgroundColor: 'rgba(239, 68, 68, 0.1)',
                        borderColor: 'rgba(239, 68, 68, 0.35)',
                        color: '#EF4444',
                      }}
                    >
                      Unsupported in V1
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {canModify && !isEditing && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingStepId(step.id);
                        setEditTitle(step.title);
                        setEditDescription(step.description);
                      }}
                      className="min-h-[32px] sm:min-h-[26px] text-[11px] font-medium px-2.5 py-0.5 rounded-lg border transition-colors cursor-pointer touch-manipulation hover:border-[var(--border-strong)]"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        backgroundColor: 'var(--bg-input)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      Modify
                    </button>
                  )}
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-md border font-mono ${
                      stepTone.pulse ? 'animate-pulse' : ''
                    }`}
                    style={{
                      backgroundColor: stepTone.backgroundColor,
                      borderColor: stepTone.borderColor,
                      color: stepTone.color,
                    }}
                  >
                    {step.status.replace('_', ' ')}
                  </span>
                </div>
              </div>

              {isEditing && onModifyStep ? (
                <div
                  className="mt-2.5 space-y-2 rounded-xl border p-3"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--bg-surface-solid)',
                  }}
                >
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    placeholder="Step title"
                    className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-input)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <textarea
                    rows={2}
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    placeholder="Step description"
                    className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-input)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingStepId(null)}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs cursor-pointer touch-manipulation"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isStepBusy || !editTitle.trim()}
                      onClick={() =>
                        void handleStepAction(step.id, async () => {
                          await onModifyStep(plan.taskId, step.id, {
                            title: editTitle.trim(),
                            description: editDescription.trim(),
                          });
                          setEditingStepId(null);
                        })
                      }
                      className="min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold disabled:opacity-50 cursor-pointer touch-manipulation ultron-mentor-cta"
                    >
                      Save Step (Bumps Plan Version)
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p
                    className="mt-1.5 text-xs leading-relaxed"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {step.description}
                  </p>
                  {step.dependsOn && step.dependsOn.length > 0 && (
                    <p
                      className="mt-1 text-[11px] font-mono"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Depends on:{' '}
                      {step.dependsOn
                        .map((depId) => {
                          const depIdx = plan.steps.findIndex((candidate) => candidate.id === depId);
                          return depIdx >= 0
                            ? `Step ${String(depIdx + 1).padStart(2, '0')}`
                            : depId;
                        })
                        .join(', ')}
                    </p>
                  )}
                </>
              )}

              {step.error && (
                <div
                  className="mt-2.5 text-xs border p-2.5 rounded-xl"
                  style={{
                    color: '#EF4444',
                    backgroundColor: 'rgba(239, 68, 68, 0.08)',
                    borderColor: 'rgba(239, 68, 68, 0.28)',
                  }}
                >
                  Error: {step.error}
                </div>
              )}

              {step.result && (
                <div
                  className="mt-2.5 text-xs border p-2.5 rounded-xl font-mono whitespace-pre-wrap leading-relaxed"
                  style={{
                    color: 'var(--text-primary)',
                    backgroundColor: 'rgba(16, 185, 129, 0.08)',
                    borderColor: 'rgba(16, 185, 129, 0.28)',
                  }}
                >
                  {step.result}
                </div>
              )}

              {/* Server-Authoritative Consequential Step Approval Gate */}
              {step.status === 'waiting_approval' && step.executable !== false && (
                <div
                  className="mt-3 flex flex-wrap items-center gap-2.5 pt-3 border-t"
                  style={{ borderColor: 'rgba(245, 158, 11, 0.26)' }}
                >
                  <span className="text-xs font-medium" style={{ color: '#D97706' }}>
                    Consequential action ({step.actionType || 'action'}) requires explicit server-verified approval.
                  </span>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {hasValidToken && (
                      <button
                        type="button"
                        disabled={isStepBusy}
                        onClick={() =>
                          void handleStepAction(step.id, async () => {
                            await onApproveStep(
                              plan.taskId,
                              step.id,
                              step.actionType || 'action',
                              step.params ?? {},
                              step.approvalToken!,
                            );
                          })
                        }
                        className="min-h-[38px] sm:min-h-[32px] px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors disabled:opacity-50 cursor-pointer touch-manipulation"
                      >
                        {isStepBusy ? 'Executing…' : 'Approve & Execute'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isStepBusy}
                      onClick={() =>
                        void handleStepAction(step.id, async () => {
                          await onRequestFreshApproval(
                            plan.taskId,
                            step.id,
                            step.actionType || 'action',
                            step.params ?? {},
                          );
                        })
                      }
                      className="min-h-[38px] sm:min-h-[32px] px-3 py-1.5 border text-xs font-medium rounded-lg transition-colors disabled:opacity-50 cursor-pointer touch-manipulation hover:border-[var(--border-strong)]"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {hasValidToken ? 'Refresh Approval' : 'Request Approval Token'}
                    </button>
                  </div>
                </div>
              )}

              {step.executable === false && step.status !== 'failed' && step.status !== 'completed' && (
                <div
                  className="mt-3 rounded-xl border px-3 py-2 text-xs"
                  style={{
                    borderColor: 'rgba(239, 68, 68, 0.3)',
                    backgroundColor: 'rgba(239, 68, 68, 0.08)',
                    color: '#EF4444',
                  }}
                >
                  ULTRON V1 cannot directly execute this external or mutating operation. Modify the step to a supported capability or cancel the task.
                </div>
              )}

              {/* Unknown Outcome Truthful Reconciliation Gate */}
              {step.status === 'unknown_outcome' && (
                <div
                  className="mt-3 flex flex-wrap items-center gap-2.5 pt-3 border-t"
                  style={{ borderColor: 'rgba(244, 63, 94, 0.26)' }}
                >
                  <span className="text-xs font-medium" style={{ color: '#E11D48' }}>
                    Interrupted consequential step — outcome unknown. Server receipt verification is required to confirm completion; otherwise acknowledge failure:
                  </span>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isStepBusy}
                      onClick={() =>
                        void handleStepAction(step.id, async () => {
                          await onReconcile(
                            plan.taskId,
                            step.id,
                            'success',
                            'Reconciled via server execution receipt check',
                            step.executionReceipt
                              ? { executionReceipt: step.executionReceipt }
                              : undefined,
                          );
                        })
                      }
                      className="min-h-[38px] sm:min-h-[32px] px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs rounded-lg disabled:opacity-50 cursor-pointer touch-manipulation"
                      title="Checks the server execution ledger for a verified receipt; unverified success claims are rejected"
                    >
                      Verify Server Receipt
                    </button>
                    <button
                      type="button"
                      disabled={isStepBusy}
                      onClick={() =>
                        void handleStepAction(step.id, async () => {
                          await onReconcile(
                            plan.taskId,
                            step.id,
                            'failed',
                            'Manually acknowledged as failed after interrupted execution',
                          );
                        })
                      }
                      className="min-h-[38px] sm:min-h-[32px] px-3.5 py-1.5 bg-red-600 hover:bg-red-500 text-white font-medium text-xs rounded-lg disabled:opacity-50 cursor-pointer touch-manipulation"
                    >
                      Acknowledge Failure
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Structured Completion Report */}
      {plan.completionReport && (
        <div
          className="mt-4 rounded-xl border p-3.5 text-xs space-y-2"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
          }}
        >
          <div
            className="flex items-center justify-between font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <span>Task Execution Summary</span>
            <span
              className="font-mono text-[11px] tabular-nums"
              style={{ color: 'var(--text-muted)' }}
            >
              {plan.completionReport.completedSteps}/{plan.completionReport.totalSteps} completed
            </span>
          </div>
          <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {plan.completionReport.summary}
          </p>
          {plan.completionReport.failures && plan.completionReport.failures.length > 0 && (
            <div className="space-y-0.5 text-[11px]" style={{ color: '#EF4444' }}>
              <div className="font-semibold">Failures / Unresolved:</div>
              {plan.completionReport.failures.map((item, i) => (
                <div key={`fail-${i}`}>• {item}</div>
              ))}
            </div>
          )}
          {plan.completionReport.remainingWork && plan.completionReport.remainingWork.length > 0 && (
            <div className="space-y-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <div className="font-semibold">Remaining / Blocked Work:</div>
              {plan.completionReport.remainingWork.map((item, i) => (
                <div key={`rem-${i}`}>• {item}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
