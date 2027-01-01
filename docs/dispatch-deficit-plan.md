# Business Task Dispatch Deficit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace reminder-driven parallelism with a verifiable business-task snapshot, dispatch-deficit calculation, and event-driven補位.

**Architecture:** Keep alma-flow as the only execution ledger. Add a read-only business-task adapter boundary and a deterministic deficit calculator; do not treat auto execution mirrors as business work. The host remains the only Task creator, so every dispatch result is reconciled against real Task IDs and an unfulfilled deficit stays visible instead of being cleared by a reply.

**Tech Stack:** Node.js ESM, Alma plugin events/commands, existing alma-flow ledger/schedule/handoff tests.

---

### Task 1: Define the business snapshot contract

**Files:**
- Create: `alma-flow/business-tasks.mjs`
- Create: `alma-flow/tests/business-tasks.test.mjs`
- Mirror: `local/plugin/business-tasks.mjs`, `local/business-tasks.test.mjs`

- [ ] Write failing tests for a normalized snapshot `{source, snapshotId, tasks, complete}` and task fields `id,status,depends,writeScope,resource,owner,revision`.
- [ ] Verify missing/incomplete sources return `{complete:false, reason:'source_unavailable'}` instead of an empty ready list.
- [ ] Implement only normalization and validation; no disk/remote reads and no auto-mirror inference.
- [ ] Verify tests pass in both trees.

### Task 2: Calculate dispatch deficits

**Files:**
- Create: `alma-flow/dispatch-deficit.mjs`
- Modify: `alma-flow/schedule.mjs`
- Create: `alma-flow/tests/dispatch-deficit.test.mjs`
- Mirror corresponding files in `local/plugin` and tests in `alma-flow-local`.

- [ ] Add red tests for `eligible`, `bound`, `blocked`, `unknown`, and `deficit` sets; a missing complete snapshot must produce `unknown`, never fabricated ready tasks.
- [ ] Implement deterministic filtering by dependency, status, resource, write scope, existing attempt/instance and explicit block.
- [ ] Return `dispatchPlan:{snapshotId,eligibleIds,boundIds,blocked,unknownIds,deficitIds}`.
- [ ] Ensure auto execution mirrors are excluded from business task counts but retained as execution evidence.
- [ ] Run targeted tests and existing schedule tests.

### Task 3: Reconcile host dispatch results

**Files:**
- Modify: `alma-flow/main.mjs`
- Modify: `alma-flow/handoff.mjs`
- Modify: `alma-flow/entry.mjs`
- Create/update tests for Task results and shortfall reconciliation in both trees.

- [ ] Add a red test where the plan has three eligible IDs and the host creates one Task; the remaining two stay as `unfulfilledDispatch`.
- [ ] Record actual `taskId`, role, attempt, and parent thread from `tool.didExecute`/Task completion.
- [ ] Clear a deficit only when a matching real Task instance, explicit block, dependency change, or source revision explains it.
- [ ] A prose-only assistant response must not clear a deficit or create a new authorization.
- [ ] Keep command-triggered `main_thread_context_required` fail-closed behavior.

### Task 4: Replace reminder-only trigger behavior

**Files:**
- Modify: `alma-flow/handoff.mjs`
- Modify: `alma-flow/main.mjs`
- Add trigger/deficit integration tests in both trees.

- [ ] Emit a short steer only when a new event or unfulfilled deficit exists; repeated identical snapshots are idempotent.
- [ ] Include counts and IDs from `dispatchPlan`, not mirror totals.
- [ ] After the steer is consumed, reconcile actual Task creation; if the deficit remains, expose a dispatch fault with owner, reason, next check and no infinite message loop.
- [ ] Keep user intent semantic and structured; no new regex-based stop behavior.

### Task 5: Independent verification and real-thread boundary check

**Files:** no production changes unless a failed test requires them.

- [ ] Run both trees' targeted tests, full suites and `node scripts/verify.mjs` for the independent repository.
- [ ] Run a fresh isolated host simulation proving: one business snapshot, three eligible items, two real Task IDs created, one remaining deficit; no user message is needed for the next补位 event.
- [ ] Read-only inspect the LearnScope thread; do not send a test message or change its ledger.
- [ ] Report whether a real business snapshot adapter and direct Task-creation API exist. If absent, keep the remaining deficit explicit instead of claiming autonomous full dispatch.

### Acceptance gate

- No empty business snapshot is treated as zero work.
- No auto mirror is treated as a business task.
- No prose reply clears an unfulfilled dispatch deficit.
- Repeated identical events produce no duplicate steer or Task.
- A real Task ID is required to count a dispatch as executed.
- Full tests passing is necessary but not sufficient; the isolated behavior trace and host capability boundary must be reported.
