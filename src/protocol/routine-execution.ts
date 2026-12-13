export type RoutineTaskKind = 'ai' | 'public-search';
export type RoutineContinuation = 'thread' | 'fresh';
type Binding = {kind: string; modelId: string} | null | undefined;

export function routineExecutionMode(binding: Binding) {
  if (binding?.kind === 'xiaok-hosted') return 'hosted';
  if (binding?.kind === 'local-native' && binding.modelId === 'local-agent:grok') return 'public-search';
}

export function routineTaskKind(binding: Binding): RoutineTaskKind | undefined {
  const mode = routineExecutionMode(binding);
  return mode === 'hosted' ? 'ai' : mode;
}

export function routineContinuation(taskKind: RoutineTaskKind | undefined, schedule: {kind: string}): RoutineContinuation {
  return taskKind === 'ai' && schedule.kind !== 'once' ? 'thread' : 'fresh';
}

// The occurrence owns its original thread even if recovery assigns a new job ID.
export function routineThreadId(id: string, continuation: RoutineContinuation, jobId?: string): string | null {
  if (continuation === 'thread') return 'routine-' + id;
  return jobId ? 'routine-run-' + jobId : null;
}

export interface RoutineSessionScope {
  threadId: string;
  originId: string;
}

// Older in-flight jobs must still find their checkpoints under the original room key.
export function routineSessionScope(job: {trigger?: string; originId: string; routine?: {threadId?: string}}): RoutineSessionScope | undefined {
  if ((job.trigger !== 'routine' && job.trigger !== 'recovery') || !job.routine?.threadId) return;
  return {threadId: job.routine.threadId, originId: job.originId};
}

export type RoutineTrialAction =
  | {onActive: 'wait'; waitJobId?: string; mode?: 'read-only'}
  | {onActive: 'cancel'; cancelJobId: string};

export function routineTrialAction(activeJobId?: string | null, action: 'run' | 'read-only' | 'cancel' = 'run'): RoutineTrialAction {
  if (action === 'cancel') {
    if (!activeJobId) throw new Error('routine_run_not_active');
    return {onActive: 'cancel', cancelJobId: activeJobId};
  }
  return {onActive: 'wait', ...(activeJobId ? {waitJobId: activeJobId} : {}), ...(action === 'read-only' ? {mode: action} : {})};
}

export function routineContinuationLabel(row: {continuation?: RoutineContinuation; conversationReview?: boolean}) {
  if (!row.continuation) return '';
  if (row.continuation === 'fresh') return '每次独立运行';
  return row.conversationReview ? '同一线程交付，每次重新复盘' : '沿用本任务的对话线程';
}

export function routineTrialStatus(trial: {jobId: string; waiting: boolean}, row: {activeJobId?: string | null; runs: {jobId?: string | null; state: string}[]}) {
  const receipt = row.runs.find(run => run.jobId === trial.jobId);
  if (receipt && row.activeJobId !== trial.jobId) {
    return receipt.state === 'delivered' ? '已交付，可在运行历史中查看答复。' : '运行状态已变化，请查看运行历史。';
  }
  return trial.waiting ? '正在等待当前结果，没有另开一次运行。' : '已提交，结果将回到本会话。';
}
