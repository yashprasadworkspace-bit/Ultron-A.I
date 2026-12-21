# Automation Studio — Specification

## 1. Unified Orchestration Integration
Automation Studio (`/api/studios/automation/workflows`) does **not** introduce a second execution engine. Instead, `compileAndPlanAutomationWorkflow` delegates directly to `getDefaultOrchestrator().planTask(prompt, conversationId)` to produce an executable V1 `TaskPlan` DAG.

## 2. Inspectable Workflow Blueprint Schema
Each `AutomationWorkflowBlueprint` exposes:
- `workflowId`, `name`, `description`
- `trigger`: `{ type: 'manual' | 'webhook_simulated' | 'schedule_spec_only', scheduleExpression?, honestDisclosure }`
- `steps` & `dependencies`: Mapped directly from the underlying `TaskPlan` DAG (`stepId`, `title`, `capability`, `dependsOn`, `status`, `requiresApproval`, `outputSummary`)
- `requiredPermissions` & `riskClassification` (`low | medium | high | critical`)
- `executionStatus`, `checkpoints`, `failureInfo`, and `auditHistory`

## 3. Server-Authoritative Lifecycle Controls
All workflow actions (`approve`, `pause`, `resume`, `cancel`, `retry`) verify caller ownership (`workflow.ownerId === callerId`, returning `403 WORKFLOW_ACCESS_DENIED` on mismatch) and synchronize with `IntelligenceOrchestrator.approveTask()` / `cancelTask()` / `getTaskPlan()`.

## 4. Honest Execution Disclosure
In an on-demand container environment without an external persistent scheduler daemon, scheduled triggers are explicitly labeled `schedule_spec_only` with `executionConstraint: 'on_demand_only_no_24x7_daemon'`. ULTRON never claims that unattended 24/7 background cron jobs execute while the container is asleep.
