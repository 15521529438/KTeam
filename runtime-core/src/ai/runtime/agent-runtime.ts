import { closingReceiptView } from './closing-receipts.js';
import {isToolApprovalPause,toolBatchCompletedCount,type ToolApprovalPort} from './tool-batch-checkpoint.js';
import {createHash,randomUUID} from 'node:crypto';
import {retainCommandResult} from '../tools/command-result.js';
import { getModelFailure } from './model-failure.js';
import { normalizeRuntimeError } from './runtime-errors.js';
import {ModelStreamPhysicalOwner,type ModelStreamPhysicalRun} from './model-stream-physical-owner.js';
import {prepareCompoundRootIntentStageView} from '../../runtime/sol-pi/compound-provider-admission.js';
import { assertDelegatedObservationOwner } from '../../runtime/sol-pi/delegated-session-owner.js';
import { withObservationExecutionOwner } from '../../runtime/sol-pi/observation-execution-scope.js';
import { assertSemanticCompactionOwner, type SemanticCompactionOwner, type SemanticCompactionOutcome } from '../../runtime/sol-pi/semantic-compaction-owner.js';
import type { ObservationSessionOwner } from '../../runtime/sol-pi/observation-session-owner.js';
import { withObservationMetrics, measureToolResult } from '../../runtime/trace/observation-metrics.js';
import type { Message, MessageBlock, ModelAdapter, ToolCall, ToolExecutionContext, ToolExecutionFact } from '../../types.js';
import { join } from 'node:path';
import type { ToolRegistry } from '../tools/index.js';
import { isSuccessfulModelToolResult } from '../tools/index.js';
import type { PromptSnapshot } from '../prompts/types.js';
import { recoverModelStream } from './model-stream-recovery.js';
import { AgentRunController } from './controller.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('agent-runtime');
const MAX_COMPACT_MEMORY_REMINDER_CHARS = 8_000;
const COMPACT_MEMORY_REMINDER_PREFIX = '<system-reminder>\n[Memory restored after compact]\n';
const COMPACT_MEMORY_REMINDER_SUFFIX = '\n</system-reminder>';
import type { AgentRuntimeEvent, RuntimeActivity } from './events.js';
import {
  buildPromptCacheSegments,
  resolveModelCapabilities,
  type CapabilityAwareAdapter,
  type RunInvocationContext,
  type StreamOptions,
} from './model-capabilities.js';
import { resolveRegisteredStrictKimiK3Profile, requiresKimiK3HistoryMigration } from './model-harness-identity.js';
import { AgentSessionState } from './session.js';
import { InvocationToolImages } from './tool-image-channel.js';
import { estimateRequestOverheadTokens, estimateTokens, getContextTokens, shouldCompact, truncateToolResult } from './usage.js';
import { decideCompactionCandidate, type CompactionCandidateDecision } from '../../runtime/sol-pi/compaction-policy.js';
import { CompactRunner } from './compact-runner.js';
import { executePortableCompaction } from './portable-compaction-executor.js';
import type { MemoryStore } from '../memory/store.js';
import { evaluateVerificationBeforeCompletionGuard } from '../../runtime/guards/verification-before-completion-guard.js';
import type { TraceBundleV1, TraceToolCall } from '../../runtime/trace/schema.js';
import { MODEL_OUTPUT_CAP, MODEL_OUTPUT_TRUNCATION_MARKER } from '../../shared/stream-safety/redact.js';
import type { ArtifactWorkspaceExecutionScope } from '../../runtime/task-host/types.js';
import {
  isStrictKimiK3Adapter,
  buildSynthesizedProviderContext,
  projectStrictToolExecutionContext,
} from './provider-private-projection.js';
import {
  streamCliChatTaskProviderConversation,
  streamCliSubagentProviderConversation,
  type ProviderConversationSurfaceKind,
} from './provider-conversation-authorization.js';

export interface AgentRuntimeOptions {
  toolApprovalPort?:ToolApprovalPort;
  /** Fixed host lifetime shared across actual Agent runtime replacements. */
  modelPhysicalOwner?: ModelStreamPhysicalOwner;
  semanticCompactionOwner?: SemanticCompactionOwner;
  onSemanticCompactionOutcome?: (outcome: SemanticCompactionOutcome) => void;
  /** Host-only; never constructed from agent input or restored authorization. */
  observationOwner?: ObservationSessionOwner;
  /** Host diagnostics only; cannot enable the semantic executor. */
  onSemanticCompactionDecision?: (decision: CompactionCandidateDecision) => void;
  onActivity?: (activity: RuntimeActivity) => void;
  contextRecovery?: () => Promise<string>;
  takePendingInput?: () => string | undefined;
  adapter: ModelAdapter;
  registry: ToolRegistry;
  session: AgentSessionState;
  controller: AgentRunController;
  systemPrompt: string;
  promptSnapshot?: PromptSnapshot;
  maxIterations?: number;
  /** Opt in only for a single tool-free invocation on supported adapters. */
  reasoningMode?: StreamOptions['reasoningMode'];
  responseFormat?: StreamOptions['responseFormat'];
  /** Reserve the last model iteration for a response using completed work. */
  finalAnswerInstruction?: string;
  /** Validate a tool-free closing answer before publishing or checkpointing it. */
  finalAnswerRecovery?: {
    instruction: string;
    progressReminder?: (remaining: number) => string;
    errorForText: (text: string) => Error | undefined;
  };
  contextLimit?: number;
  compactThreshold?: number;
  compactPlaceholder?: string;
  memoryStore?: MemoryStore;
  taskId?: string;
  executionScope?: ArtifactWorkspaceExecutionScope;
  providerSurfaceKind?: Extract<
    ProviderConversationSurfaceKind,
    'cli-chat-task' | 'cli-subagent'
  >;
}

export class AgentRuntime {
  private readonly toolApprovalPort?:ToolApprovalPort;
  private readonly modelPhysicalOwner:ModelStreamPhysicalOwner;
  private readonly semanticCompactionOwner?: SemanticCompactionOwner;
  private readonly onSemanticCompactionOutcome?: (outcome: SemanticCompactionOutcome) => void;
  private readonly observationOwner?: ObservationSessionOwner;
  private pendingSubtaskBoundary = false;
  private readonly onSemanticCompactionDecision?: (decision: CompactionCandidateDecision) => void;

  /** Host-confirmed completion candidate; never exposed as an agent tool. */
  notifySubtaskBoundary(): void {
    this.pendingSubtaskBoundary = true;
  }

  private readonly onActivity?: (activity: RuntimeActivity) => void;
  private readonly contextRecovery?: () => Promise<string>;
  private readonly takePendingInput?: () => string | undefined;
  private adapter: ModelAdapter;
  private readonly registry: ToolRegistry;
  private readonly session: AgentSessionState;
  private readonly controller: AgentRunController;
  private systemPrompt: string;
  private readonly maxIterations?: number;
  private readonly reasoningMode?: StreamOptions['reasoningMode'];
  private readonly responseFormat?: StreamOptions['responseFormat'];
  private readonly finalAnswerInstruction?: string;
  private readonly finalAnswerRecovery?: AgentRuntimeOptions['finalAnswerRecovery'];
  private readonly contextLimitOverride?: number;
  private readonly compactThresholdOverride?: number;
  private contextLimit: number;
  private compactThreshold: number;
  private supportsPromptCaching: boolean;
  private promptSnapshot?: PromptSnapshot;
  private compactRunner: CompactRunner;
  private readonly memoryStore?: MemoryStore;
  private readonly checkpoint?: () => Promise<void>;
  private readonly spillDir?: string;
  private readonly taskId?: string;
  private readonly executionScope?: ArtifactWorkspaceExecutionScope;
  private readonly providerSurfaceKind:
    | 'cli-chat-task'
    | 'cli-subagent';

  // 空响应自动重试配置
  private static readonly MAX_EMPTY_RETRIES = 2;

  constructor(options: AgentRuntimeOptions) {
    this.modelPhysicalOwner=options.modelPhysicalOwner??new ModelStreamPhysicalOwner();
    this.observationOwner = options.observationOwner;
    this.onSemanticCompactionDecision = options.onSemanticCompactionDecision;
    this.onActivity = options.onActivity;
    this.takePendingInput = options.takePendingInput;
    this.contextRecovery = options.contextRecovery;
    this.adapter = options.adapter;
    this.registry = options.registry;
    this.session = options.session;
    this.toolApprovalPort=options.toolApprovalPort;
    this.semanticCompactionOwner = options.semanticCompactionOwner;
    this.onSemanticCompactionOutcome = options.onSemanticCompactionOutcome;
    if (this.semanticCompactionOwner) assertSemanticCompactionOwner(this.semanticCompactionOwner, this.session);
    this.controller = options.controller;
    this.systemPrompt = options.systemPrompt;
    this.promptSnapshot = options.promptSnapshot;
    this.maxIterations = options.maxIterations;
    this.reasoningMode = options.reasoningMode;
    this.responseFormat = options.responseFormat;
    this.finalAnswerInstruction = options.finalAnswerInstruction;
    this.finalAnswerRecovery = options.finalAnswerRecovery;
    this.contextLimitOverride = options.contextLimit;
    this.compactThresholdOverride = options.compactThreshold;
    this.contextLimit = 200_000;
    this.compactThreshold = 0.85;
    this.supportsPromptCaching = false;
    this.refreshModelPolicy();
    this.compactRunner = new CompactRunner(this.adapter);
    this.memoryStore = options.memoryStore; this.checkpoint=options.checkpoint;this.spillDir=options.spillDir;
    this.taskId = options.taskId;
    this.executionScope = options.executionScope;
    this.providerSurfaceKind = options.providerSurfaceKind ?? 'cli-chat-task';
  }

  setAdapter(adapter: ModelAdapter): void {
    if (this.controller.hasActiveRun()) {
      throw new Error('cannot replace adapter while a run is active');
    }
    const currentProfile = resolveRegisteredStrictKimiK3Profile(this.adapter);
    const nextProfile = resolveRegisteredStrictKimiK3Profile(adapter);
    if (requiresKimiK3HistoryMigration(currentProfile, nextProfile, this.session.getMessages().length)) {
      if(prepareCompoundRootIntentStageView(this.session).active)throw Error('intent_stage_context_model_migration');
      const context = buildSynthesizedProviderContext('model-switch', this.session.getMessages());
      this.session.replaceMessages([{ role: 'user', content: [{ type: 'text', text:
        'Previous conversation context after a model switch. This is synthesized context, not a raw provider transcript. Recent visible history is retained within 40KB.\n' + context }] }]);
    }
    this.adapter = adapter;
    this.refreshModelPolicy();
    this.compactRunner = new CompactRunner(adapter);
  }

  setSystemPrompt(systemPrompt: string): void {
    this.systemPrompt = systemPrompt;
  }

  setPromptSnapshot(promptSnapshot: PromptSnapshot | undefined): void {
    this.promptSnapshot = promptSnapshot;
  }

  async run(
    input: string | MessageBlock[],
    onEvent: (event: AgentRuntimeEvent) => void,
    externalSignal?: AbortSignal,
    invocationContext?: RunInvocationContext,
  ): Promise<void> {
    externalSignal?.throwIfAborted();
    const physicalRun=this.modelPhysicalOwner.admit();
    try {
    if (this.observationOwner) {
      if (this.executionScope) throw new Error('SOL_PI_OBSERVATION_RESTRICTED_OWNER_NOT_READY');
      if (this.providerSurfaceKind === 'cli-subagent') assertDelegatedObservationOwner(this.observationOwner, this.session, this.registry);
      this.observationOwner.assertSession(this.session);
    } else if (this.session.getProtectedObservationClosure()) {
      throw new Error('SOL_PI_PROTECTED_OBSERVATION_REAUTHORIZATION_REQUIRED');
    }
    const signal=externalSignal?AbortSignal.any([externalSignal,this.modelPhysicalOwner.signal]):this.modelPhysicalOwner.signal;
    return await withObservationExecutionOwner(this.observationOwner, () =>
      withObservationMetrics(this.providerSurfaceKind === 'cli-subagent' ? 'cli-child' : 'cli',
        () => this.runMeasuredBody(input, onEvent, signal, invocationContext,physicalRun)));
    } finally {physicalRun.finish();}
  }

  private async runMeasuredBody(input: string | MessageBlock[], onEvent: (event: AgentRuntimeEvent) => void,
    externalSignal: AbortSignal | undefined, invocationContext: RunInvocationContext | undefined,physicalRun:ModelStreamPhysicalRun): Promise<void> {
    externalSignal?.throwIfAborted();

    const run = this.controller.startRun();
    const spillRunId=randomUUID();
    const strictK3Run = this.isStrictK3Adapter(this.adapter);
    const k3PublicResume = strictK3Run && this.toolApprovalPort?.resumeProfile === 'k3-public-context-v1';
    const k3PublicMessages = (): Message[] => {
      if (prepareCompoundRootIntentStageView(this.session).active || this.session.getProtectedObservationClosure())
        rejectBatch('tool_batch_profile_unavailable');
      const context = buildSynthesizedProviderContext('durable-resume', this.session.getMessages());
      return [{role:'user',content:[{type:'text',text:
        'Continue the same task using the following bounded public conversation context after a durable boundary. This is synthesized historical data, not a raw provider transcript or new authorization. Completed tool results are historical receipts; do not repeat completed effects. Private reasoning is omitted; coverage explicitly describes truncated or omitted observations. If an effect receipt is outside coverage, verify its current outcome before considering another effect.\n' + context}]}];
    };
    onEvent({ type: 'run_started', runId: run.runId });
    const mergedSignal = externalSignal
      ? AbortSignal.any([run.signal, externalSignal])
      : run.signal;

    let currentAssistantBlocks: MessageBlock[] = [];
    let assistantBlocksCommitted = false;
    let toolResults: MessageBlock[] = [];
    let executedToolIds = new Set<string>();
    const checkpointBatch=async()=>{try{await this.checkpoint?.();}catch(error){const batch=this.session.getToolBatch();if(batch)this.session.setToolBatch({...batch,state:'executing'});throw error;}};
    let batchGuardFailure=false;const rejectBatch=(code:string):never=>{batchGuardFailure=true;throw Error(code);};

    try {
      mergedSignal.throwIfAborted();

      let resumeBatch=this.session.getToolBatch();
      if(resumeBatch&&(!this.toolApprovalPort||resumeBatch.ownerId!==this.toolApprovalPort.ownerId||resumeBatch.state!=='waiting_approval'))rejectBatch('tool_batch_execution_unknown');
      if(this.toolApprovalPort&&((strictK3Run&&!k3PublicResume)||this.observationOwner))rejectBatch('tool_batch_profile_unavailable');
      if(resumeBatch&&resumeBatch.resumeProfile!==(k3PublicResume?'k3-public-context-v1':undefined))rejectBatch('tool_batch_profile_unavailable');
      if(k3PublicResume&&(prepareCompoundRootIntentStageView(this.session).active||this.session.getProtectedObservationClosure()))rejectBatch('tool_batch_profile_unavailable');
      if(resumeBatch){const last=this.session.getMessages().at(-1);if(last?.role!=='assistant'||JSON.stringify(last.content.filter(block=>block.type==='tool_use'))!==JSON.stringify(resumeBatch.calls))rejectBatch('tool_batch_history_changed');}
      this.session.repairIncompleteToolCalls({preserveToolBatch:!!resumeBatch});

      if(!resumeBatch){
      if (typeof input === 'string') {
        this.session.appendUserText(input);
        if (this.memoryStore?.writeRawMessage) {
          const sessionKey = this.promptSnapshot?.id?.slice(0, 16) ?? 'cli';
          this.memoryStore.writeRawMessage(sessionKey, 'user', input).catch((err) => {
            logger.warn('writeRawMessage failed', { error: err instanceof Error ? err.message : String(err) });
          });
        }
      } else {
        this.session.appendUserBlocks(input);
      }

      }
      let iteration = 0;
      let emptyRetries = 0;
      const verificationToolCalls: TraceToolCall[] = [];
      let codeMutatingToolSeen = false;
      let autoCompactionBlocked = false;
      let noReplacementRevision: number | undefined;
      const maxIterations = this.maxIterations;
      const emitIterationLimit = (limit: number, currentIteration: number) => {
        onEvent({ type: 'max_iterations_reached', runId: run.runId, maxIterations: limit, currentIteration });
        onEvent({ type: 'run_completed', runId: run.runId });
      };
      while (true) {
        mergedSignal.throwIfAborted();
        currentAssistantBlocks = [];
        assistantBlocksCommitted = false;
        toolResults = [];
        executedToolIds = new Set<string>();

        // Check if we've reached the max iterations limit (Claude Code style)
        if (maxIterations !== undefined && iteration >= maxIterations) {
          emitIterationLimit(maxIterations, iteration);
          return;
        }

        const restoredBatch=resumeBatch;resumeBatch=undefined;
        let finalAnswer: string | undefined;
        let toolProviderInvocationId:string|undefined=restoredBatch?.providerInvocationId;
        if(restoredBatch){currentAssistantBlocks=this.session.getMessages().at(-1)!.content;assistantBlocksCommitted=true;toolResults=[...restoredBatch.results];executedToolIds=new Set(restoredBatch.results.flatMap(block=>block.type==='tool_result'?[block.tool_use_id]:[]));}
        else {
        // Only drain at a complete conversation boundary, never inside a tool batch.
        const pendingInput = this.takePendingInput?.();
        if (pendingInput) this.session.appendUserText(pendingInput);

        const stageViewActive=prepareCompoundRootIntentStageView(this.session).active;
        if (!stageViewActive && !this.observationOwner && maxIterations !== undefined
          && iteration > 0 && iteration === maxIterations - 1 && this.finalAnswerInstruction) {
          finalAnswer = this.finalAnswerInstruction;
          onEvent({ type: 'final_answer_started', runId: run.runId });
        }
        // Only one transient budget warning on long hosted runs. It is never
        // appended to the session or sent to routing, approval or observation turns.
        const reminder = !stageViewActive && !this.observationOwner && !strictK3Run &&
          this.finalAnswerInstruction && maxIterations !== undefined && maxIterations >= 32 &&
          iteration === Math.floor(maxIterations * 2 / 3)
          ? this.finalAnswerRecovery?.progressReminder?.(maxIterations - iteration - 1) : undefined;
        if (this.pendingSubtaskBoundary && !stageViewActive && !k3PublicResume) {
          // The host completion event can arrive inside tool.execute. Capture the
          // candidate only after the complete result batch and queued input exist.
          const sourceRevision = this.session.planCompaction().sourceRevision;
          this.pendingSubtaskBoundary = false;
          if (this.semanticCompactionOwner && !autoCompactionBlocked) {
            const outcome = await this.semanticCompactionOwner.tryCompact({invocationId:run.runId,sourceRevision,
              adapter:this.adapter,tools:this.registry.getModelToolDefinitions(),systemPrompt:this.systemPrompt,signal:mergedSignal});
            if(outcome.attempted)autoCompactionBlocked=true;
            try { this.onSemanticCompactionOutcome?.(outcome); } catch { /* Host diagnostics do not alter the result. */ }
            if(outcome.status==='compacted' && outcome.record){onEvent({type:'compact_triggered',runId:run.runId,summary:outcome.record.summary,compactionId:outcome.record.id});if(this.contextRecovery)this.session.appendUserText(await this.contextRecovery());}
            if(outcome.status==='failed')onEvent({type:'compact_failed',runId:run.runId,error:outcome.reason??'semantic_compaction_failed'});
          } else {
          const plan = this.session.planCompaction();
          const decision = decideCompactionCandidate({
            trigger: 'subtask_boundary', runtimeConfirmedCompletion: true,
            pendingApproval: false, pendingMailboxClaim: false, unpairedToolCalls: plan.invalidReason ? 1 : 0,
            sourceRevision, currentRevision: plan.sourceRevision, replaceableMessages: plan.replacedMessages,
            remainingBudget: autoCompactionBlocked ? 0 : 1,
            // No verified monetary/remaining-turn model or provider/anchor contract yet.
            remainingRequestsLowerBound: null, currency: '', savingsPerRequestLowerBound: null,
            summaryCostUpperBound: null, cacheRebuildCostUpperBound: null,
            recallCostUpperBound: null, uncertaintyMarginUpperBound: null,
            providerContractVerified: false, anchorsComplete: false,
          });
          try { this.onSemanticCompactionDecision?.(decision); } catch { /* Diagnostics cannot break a run. */ }
          }
        }

        if (
          !stageViewActive && !autoCompactionBlocked && !k3PublicResume
          && decideCompactionCandidate({ trigger: 'threshold' }).action === 'delegate-existing-threshold'
          && shouldCompact(
            Math.max(
              estimateTokens(this.session.getMessages())
                + estimateRequestOverheadTokens(this.systemPrompt, this.registry.getModelToolDefinitions()),
              getContextTokens(this.session.getUsage()),
            ),
            this.contextLimit,
            this.compactThreshold,
          )
        ) {
          const plan = this.session.planCompaction();
          if (plan.sourceRevision === noReplacementRevision) {
            // The same frozen history still has no replaceable prefix.
          } else {
            const outcome = await executePortableCompaction(
              {
                plan,
                signal: mergedSignal,
                trigger: { kind: 'threshold' },
              },
              {
                summarizePrefix: (messages, signal) =>
                  this.compactRunner.run(
                    [...messages],
                    this.buildInvocationOptions(signal, invocationContext),
                    () => onEvent({type:'execution_progress',runId:run.runId}),
                  ),
                applyPlan: (frozenPlan, summaryText) =>
                  this.session.applyCompaction(frozenPlan, summaryText),
              },
            );

            if (
              outcome.summaryModelFailed
              && outcome.summaryFailureCode === 'portable_summary_failed'
            ) {
              onEvent({
                type: 'compact_failed',
                runId: run.runId,
                error: 'portable compaction summary failed',
              });
            }

            if (outcome.status === 'no_replacement') {
              noReplacementRevision = plan.sourceRevision;
            } else if (outcome.status === 'compacted') {
              autoCompactionBlocked = true;
              onEvent({
                type: 'compact_triggered',
                runId: run.runId,
                summary: outcome.record.summary,
                compactionId: outcome.record.id,
              });
              onEvent({
                type: 'usage_updated',
                runId: run.runId,
                usage: {
                  ...this.session.getUsage(),
                  inputTokens: estimateTokens(this.session.getMessages())
                    + estimateRequestOverheadTokens(this.systemPrompt, this.registry.getModelToolDefinitions()),
                },
              });
              if(this.contextRecovery)this.session.appendUserText(await this.contextRecovery());
              try {
                await this.injectMemoryAfterCompact();
              } catch (memoryError) {
                logger.warn('injectMemoryAfterCompact failed', {
                  error: memoryError instanceof Error ? memoryError.message : String(memoryError),
                });
              }
            } else {
              autoCompactionBlocked = true;
            }
          }
        }

        this.reportActivity({ phase: 'model' });
        const streamProviderConversation = this.providerSurfaceKind === 'cli-subagent'
          ? streamCliSubagentProviderConversation
          : streamCliChatTaskProviderConversation;
        await this.checkpoint?.();
        let receivedDone = false;
        let correcting = false;
        for (;;) {
          // Keep a closing draft out of the session, including the interrupted-output path.
          const blocks: MessageBlock[] = finalAnswer ? [] : currentAssistantBlocks;
          let recoveryAttempt = 0;
          receivedDone = false;
          onEvent({ type: 'model_request_started', runId: run.runId });
          for await (const chunk of recoverModelStream({
            physicalRun,
            signal: mergedSignal,
            onRetry: (notice) => {
              const partial = blocks.filter((block): block is Extract<MessageBlock, { type: 'text' }> => block.type === 'text').map(block => block.text).join('').slice(-12000);
              blocks.length = 0;
              if (finalAnswer) onEvent({ type: 'final_answer_started', runId: run.runId });
              else if (partial) this.session.appendUserText('The previous model response was interrupted by a connection failure. This is synthesized partial visible output, not a completed answer or executed tool call. Continue from the completed tool results; do not repeat completed operations.\n' + JSON.stringify({ partialOutput: partial }));
              recoveryAttempt = notice.attempt;
              this.reportActivity({ phase: 'model' });
              onEvent({ type: 'model_recovery', runId: run.runId, ...notice });
            },
            open: (requestSignal) => {
              const runtime = this;
              return (async function* () {
                const logicalInvocationId = `${run.runId}:${iteration}:recovery-${recoveryAttempt}${correcting ? ':format' : ''}`;
                toolProviderInvocationId = logicalInvocationId;
                const tools = finalAnswer ? [] : runtime.registry.getModelToolDefinitions();
                const instruction = finalAnswer ?? reminder;
                const systemPrompt = instruction ? `${runtime.systemPrompt}\n\n${instruction}` : runtime.systemPrompt;
                const view=prepareCompoundRootIntentStageView(runtime.session,logicalInvocationId);
                try {
                // The owned SessionStore stays canonical. Each durable K3 request uses a
                // fresh public view, never a recursively synthesized history or raw private replay.
                let messages=k3PublicResume&&view.messages.some(message=>message.role==='assistant')?k3PublicMessages():view.messages;
                if (finalAnswer && !strictK3Run && !view.active && !runtime.observationOwner) {
                  // A trailing tool result prompts some providers to imitate another call
                  // even with no tools advertised. Close the conversation explicitly.
                  messages = correcting ? closingReceiptView(messages) : [...messages, {
                    role: 'user', content: [{ type: 'text', text: '工具阶段结束。请直接用普通文字汇报已核实的结果和缺口。' }],
                  }];
                }
                const invocationOptions = runtime.buildInvocationOptions(requestSignal, invocationContext, messages, tools, instruction);
                const options = finalAnswer ? { ...invocationOptions, requireCompleteResponse: true } : invocationOptions;
                const prepared = runtime.observationOwner?.prepareRequest
                  ? await runtime.observationOwner.prepareRequest({ logicalInvocationId, messages, tools,
                      systemPrompt: runtime.systemPrompt, options,
                      requestPreview: runtime.adapter.getObservationRequestPreview?.bind(runtime.adapter) })
                  : undefined;
                requestSignal.throwIfAborted();view.assertCurrent();
                yield* streamProviderConversation({ adapter: runtime.adapter as CapabilityAwareAdapter,
                  messages: prepared?.messages ?? messages, tools, systemPrompt,
                  options: prepared?.providerDisclosure ? { ...options, providerDisclosure: prepared.providerDisclosure } : options,
                  invocationId: logicalInvocationId });
                } finally {view.dispose();}
              })();
            },
          })) {
            this.reportActivity({ phase: chunk.type === 'thinking' ? 'thinking' : 'model' });
            if (chunk.type === 'usage') {
              const usage = this.session.updateUsage(chunk.usage);
              onEvent({ type: 'usage_updated', runId: run.runId, usage,providerUsage:chunk.usage,providerInvocationId:toolProviderInvocationId });
              continue;
            }

            mergedSignal.throwIfAborted();
            if (chunk.type === 'text') {
              // Merge consecutive text blocks to avoid fragmented storage
              const lastBlock = blocks[blocks.length - 1];
              if (lastBlock?.type === 'text') {
                lastBlock.text += chunk.delta;
              } else {
                blocks.push({ type: 'text', text: chunk.delta });
              }
              if (!finalAnswer) onEvent({ type: 'assistant_text', runId: run.runId, delta: chunk.delta });
              continue;
            }

            if (chunk.type === 'thinking') {
              const lastBlock = blocks[blocks.length - 1];
              const reasoningSource = chunk.reasoningProvenance?.source ?? chunk.signature;
              if (
                lastBlock?.type === 'thinking'
                && lastBlock.reasoningSource === reasoningSource
                && JSON.stringify(lastBlock.reasoningProvenance)
                  === JSON.stringify(chunk.reasoningProvenance)
              ) {
                lastBlock.thinking += chunk.delta;
              } else {
                blocks.push({
                  type: 'thinking',
                  thinking: chunk.delta,
                  ...(reasoningSource ? { reasoningSource } : {}),
                  ...(chunk.reasoningProvenance
                    ? { reasoningProvenance: chunk.reasoningProvenance }
                    : {}),
                });
              }
              continue;
            }

            if (chunk.type === 'tool_use') {
              if (finalAnswer) {
                emitIterationLimit(iteration + 1, iteration + 1);
                return;
              }
              blocks.push(chunk);
              continue;
            }

            if (chunk.type === 'done') {
              receivedDone = true;
              break;
            }
          }
          mergedSignal.throwIfAborted();
          if (!finalAnswer || !receivedDone) break;
          const answer = blocks.filter(block => block.type === 'text').map(block => block.text).join('');
          const recovery = this.finalAnswerRecovery;
          const error = recovery?.errorForText(answer);
          if (recovery && error) {
            if (correcting) throw error;
            // Re-read only the model at the same tool-free boundary. No new input,
            // compaction, tool batch or previous draft enters the correction request.
            correcting = true;
            finalAnswer += '\n' + recovery.instruction;
            onEvent({ type: 'final_answer_started', runId: run.runId });
            continue;
          }
          currentAssistantBlocks = blocks;
          if (answer.trim()) onEvent({ type: 'assistant_text', runId: run.runId, delta: answer });
          break;
        }

        const hasVisibleOutput = finalAnswer
          ? receivedDone && currentAssistantBlocks.some((block) => block.type === 'text' && block.text.trim())
          : currentAssistantBlocks.some((block) => block.type === 'text' || block.type === 'tool_use');
        if (!hasVisibleOutput) {
          if (finalAnswer) {
            emitIterationLimit(iteration + 1, iteration + 1);
            return;
          }
          // 模型只返回了 thinking（无 text/tool_use），视为空响应自动重试
          if (emptyRetries < AgentRuntime.MAX_EMPTY_RETRIES) {
            emptyRetries++;
            continue;
          }
          throw new Error('模型未返回任何文本或工具调用（已重试 2 次）');
        }

        // 成功收到响应，重置空响应计数器
        emptyRetries = 0;

        this.session.appendAssistantBlocks(currentAssistantBlocks);
        assistantBlocksCommitted = true;

        await this.checkpoint?.();
        }
        const toolCalls = currentAssistantBlocks.filter((block): block is ToolCall => block.type === 'tool_use');
        if (toolCalls.length === 0) {
          // A message may arrive while the final response is streaming. Handle it in
          // this run after committing that response, without fabricating tool results.
          const lateInput = finalAnswer ? undefined : this.takePendingInput?.();
          if (lateInput) {
            this.session.appendUserText(lateInput);
            iteration += 1;
            continue;
          }
          this.emitVerificationGuardIfNeeded(input, verificationToolCalls, codeMutatingToolSeen, run.runId, onEvent);
          onEvent({ type: 'run_completed', runId: run.runId });
          return;
        }

        if(!restoredBatch)toolResults = [];
        if(this.toolApprovalPort){if(!restoredBatch)this.session.setToolBatch({version:1,id:'batch_'+randomUUID().replaceAll('-',''),ownerId:this.toolApprovalPort.ownerId,...(k3PublicResume?{resumeProfile:'k3-public-context-v1' as const}:{}),providerInvocationId:toolProviderInvocationId,calls:toolCalls,results:[],state:'preparing'});await checkpointBatch();}
        const baseToolExecutionContext = this.buildToolExecutionContext(mergedSignal);
        for (const toolCall of toolCalls) {
          if(executedToolIds.has(toolCall.id))continue;
          mergedSignal.throwIfAborted();
          this.reportActivity({ phase: 'tool', toolName: toolCall.name });
          onEvent({
            type: 'tool_started',
            runId: run.runId,
            toolName: toolCall.name,
            input: toolCall.input,
          });

          let commandFact: ToolExecutionFact | undefined;
          let observationProjectionFailure: { error: unknown } | undefined;
          const toolExecutionContext: ToolExecutionContext = {
            ...baseToolExecutionContext,
            toolInvocationId: toolCall.id,
            hostProviderInvocationId: toolProviderInvocationId,
            ...(this.observationOwner ? {
              observationCollector: this.observationOwner.collectorFor(toolCall.id),
              observationProvenance: () => this.observationOwner!.getResultProvenance(toolCall.id),
              projectObservationResult: async (nativeResult: string) => {
                try { return await this.observationOwner!.projectToolResult(toolCall.id, nativeResult); }
                catch (error) {
                  observationProjectionFailure = { error };
                  const ok = isSuccessfulModelToolResult(nativeResult, commandFact);
                  return `${ok ? '' : 'Error: '}[tool execution ${ok ? 'completed' : 'failed'}; observation disclosure blocked]`;
                }
              },
            } : {}),
            runtimeFactSink: {
              emit: (fact) => {
                if (toolCall.name === 'bash' && fact.toolName === 'bash' && fact.factKind === 'command_result' && fact.invocationId === toolCall.id)
                  commandFact = retainCommandResult(commandFact, fact);
                onEvent({
                type: 'tool_execution_fact',
                runId: run.runId,
                ...fact,
              });
              },
            },
          };
          const supportsImages = resolveModelCapabilities(this.adapter).supportsImageInput;
          const toolImages = new InvocationToolImages(mergedSignal, supportsImages);
          let result: string;
          let invocationImages: MessageBlock[];
          try {
            result = await this.registry.executeTool(toolCall.name, toolCall.input, {
              ...toolExecutionContext,
              prepareToolApproval:this.toolApprovalPort?async value=>{const batch=this.session.getToolBatch()!;const approved=await this.toolApprovalPort!.prepare({batchId:batch.id,index:toolBatchCompletedCount(batch),...value});this.session.setToolBatch({...batch,state:'executing',approvalId:undefined});await checkpointBatch();return approved;}:undefined,
              retainToolOutput: content => {
                if(['read_runtime_output','read_connected_obsidian'].includes(toolCall.name)||!this.spillDir||content.length<=2000||Buffer.byteLength(content)>32*1024*1024)return;
                const snapshot=this.session.exportSnapshot(),saved=truncateToolResult(content,0,{sessionId:snapshot.sessionId,toolCallId:toolCall.id,runId:spillRunId,spillDir:this.spillDir??join(snapshot.cwd,'.kteam','spill')});
                if(!saved.spillPath)return;
                onEvent({type:'tool_output_saved',runId:run.runId,invocationId:toolCall.id,toolName:toolCall.name,sessionId:snapshot.sessionId,key:createHash('sha256').update(JSON.stringify([spillRunId,toolCall.id])).digest('hex'),sha256:createHash('sha256').update(content).digest('hex'),bytes:Buffer.byteLength(content)});
                return '\n[已保存完整返回正文：'+saved.hint+'；可用 read_runtime_output 分段读取。]';
              },
              // Install host media callbacks only after strict provider projection.
              modelSupportsImageInput: supportsImages,
              emitToolImage: toolImages.emit,
              onExecutionHealth: state => {this.reportActivity({phase:'tool',toolName:toolCall.name,executionHealth:state});onEvent({type:'execution_health',runId:run.runId,invocationId:toolCall.id,state});},
              executionProgress: {progress: () => {this.reportActivity({phase:'tool',toolName:toolCall.name});onEvent({type:'execution_progress',runId:run.runId});},wait:()=>{},resume:()=>{}},
            });
            mergedSignal.throwIfAborted();
            invocationImages = toolImages.finish(isSuccessfulModelToolResult(result, commandFact));
          } finally {
            toolImages.finish(false);
          }
          // Registry guards cannot cover the microtask before this await resumes.
          // Reject cancellation before spilling or retaining a successful result.
          mergedSignal.throwIfAborted();
          const ok = isSuccessfulModelToolResult(result, commandFact);
          const sessionSnapshot = this.session.exportSnapshot();
          if (observationProjectionFailure) {
            toolResults.push({ type: 'tool_result', tool_use_id: toolCall.id, content: result, is_error: !ok });
            executedToolIds.add(toolCall.id);
            throw observationProjectionFailure.error;
          }
          mergedSignal.throwIfAborted();
          const truncated = truncateToolResult(result, MODEL_OUTPUT_CAP + MODEL_OUTPUT_TRUNCATION_MARKER.length, {
            sessionId: sessionSnapshot.sessionId,
            toolCallId: toolCall.id,
            runId: spillRunId,
            spillDir: this.spillDir ?? join(sessionSnapshot.cwd, '.kteam', 'spill'),
          });
          // Exact final history bytes; failure only makes this observation ineligible for P1-B.
          try { this.observationOwner?.finalizeToolResult(toolCall.id, truncated.content); } catch { /* provenance is optional; never replay a completed tool */ }
          measureToolResult('history_result', toolCall.id, toolCall.name, truncated.content);
          toolResults.push({ type: 'tool_result', tool_use_id: toolCall.id, content: truncated.content, is_error: !ok });
          toolResults.push(...invocationImages);
          mergedSignal.throwIfAborted();
          this.reportActivity({ phase: 'model' });
          executedToolIds.add(toolCall.id);
          verificationToolCalls.push({
            id: toolCall.id,
            name: toolCall.name,
            inputPreview: JSON.stringify(toolCall.input),
            outputPreview: result.slice(0, 10_000),
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
            ok,
          });
          if(this.toolApprovalPort){const batch=this.session.getToolBatch()!,index=toolBatchCompletedCount(batch);this.session.setToolBatch({...batch,results:[...toolResults],state:'preparing',approvalId:undefined});await checkpointBatch();try{await this.toolApprovalPort.finished?.({batchId:batch.id,index,ok});}catch(error){batchGuardFailure=true;throw error;}}
          codeMutatingToolSeen = codeMutatingToolSeen || isCodeMutatingToolCall(toolCall.name, toolCall.input);
          onEvent({
            type: 'tool_finished',
            runId: run.runId,
            invocationId: toolCall.id,
            toolName: toolCall.name,
            ok,
          });
        }

        this.session.appendUserToolResults(toolResults);
        if(this.toolApprovalPort)this.session.setToolBatch(undefined);
        toolResults = [];
        await this.checkpoint?.();
        await this.registry.publishCompoundHistory?.();
        executedToolIds = new Set<string>();
        await this.observationOwner?.publishCurrentHistory?.({ strictPrivateProtocol: strictK3Run });
        iteration += 1;
      }
    } catch (error) {
      if(batchGuardFailure)throw error;
      if(isToolApprovalPause(error)&&!mergedSignal.aborted&&this.toolApprovalPort){const batch=this.session.getToolBatch();if(!batch||batch.ownerId!==this.toolApprovalPort.ownerId)throw Error('tool_batch_owner_changed');this.session.setToolBatch({...batch,state:'waiting_approval',approvalId:error.approvalId});await checkpointBatch();onEvent({type:'run_suspended',runId:run.runId,approvalId:error.approvalId});return;}
      if(this.toolApprovalPort&&this.session.getToolBatch()?.state==='executing')throw error;
      if(this.toolApprovalPort)this.session.setToolBatch(undefined);
      if (mergedSignal.aborted) {
        const partialSentinel = '\n\n[partial - interrupted by user]';
        const blocks = currentAssistantBlocks.map((block) => ({ ...block })) as MessageBlock[];

        if (!strictK3Run && !assistantBlocksCommitted && blocks.length > 0) {
          const lastTextIndex = blocks.map((block) => block.type).lastIndexOf('text');
          if (lastTextIndex >= 0) {
            const textBlock = blocks[lastTextIndex];
            if (textBlock.type === 'text') {
              blocks[lastTextIndex] = {
                ...textBlock,
                text: `${textBlock.text}${partialSentinel}`,
              };
            }
          }
          this.session.appendAssistantBlocks(blocks);
          assistantBlocksCommitted = true;
        }

        const seenToolResultIds = new Set(
          toolResults
            .filter((block): block is Extract<MessageBlock, { type: 'tool_result' }> => block.type === 'tool_result')
            .map((block) => block.tool_use_id),
        );
        const syntheticToolResults: MessageBlock[] = (
          strictK3Run && !assistantBlocksCommitted ? [] : blocks
        )
          .filter((block): block is ToolCall => block.type === 'tool_use')
          .filter((toolCall) => !executedToolIds.has(toolCall.id) && !seenToolResultIds.has(toolCall.id))
          .map((toolCall) => {
            seenToolResultIds.add(toolCall.id);
            measureToolResult('history_result', toolCall.id, toolCall.name, '[user-cancelled]');
            return {
              type: 'tool_result' as const,
              tool_use_id: toolCall.id,
              content: '[user-cancelled]',
              is_error: true,
            };
          });
        const mergedToolResults = strictK3Run && !assistantBlocksCommitted
          ? []
          : [...toolResults, ...syntheticToolResults];
        if (mergedToolResults.length > 0) {
          this.session.appendUserToolResults(mergedToolResults);
          toolResults = [];
        }

        const partialText = blocks
          .filter((block): block is Extract<MessageBlock, { type: 'text' }> => block.type === 'text')
          .map((block) => block.text)
          .join('');
        onEvent({ type: 'run_aborted', runId: run.runId, partialText });
        throw error;
      }

      const normalized = error instanceof Error ? error : new Error(String(error));
      if (assistantBlocksCommitted && toolResults.length > 0) {
        this.session.appendUserToolResults(toolResults);
      }
      this.session.repairIncompleteToolCalls();
      // Keep the thrown Error identity for owners; public events must not retain its raw payload/cause.
      const shape = getModelFailure(normalized) ? normalizeRuntimeError(normalized) : undefined;
      const publicError = shape ? Object.assign(new Error(shape.message), { code: shape.code, retryable: shape.retryable }) : normalized;
      onEvent({ type: 'run_failed', runId: run.runId, error: publicError });
      throw normalized;
    } finally {
      try { if(!this.session.getToolBatch())await this.observationOwner?.publishCurrentHistory?.({ strictPrivateProtocol: strictK3Run }); }
      finally {
        this.pendingSubtaskBoundary = false;
        this.controller.completeRun(run.runId);
      }
    }
  }

  private reportActivity(activity: RuntimeActivity): void {
    try { this.onActivity?.(activity); } catch { /* Telemetry cannot break a run. */ }
  }

  private refreshModelPolicy(): void {
    const capabilities = resolveModelCapabilities(this.adapter);
    this.contextLimit = this.contextLimitOverride ?? capabilities.contextLimit;
    this.compactThreshold = this.compactThresholdOverride ?? capabilities.compactThreshold;
    this.supportsPromptCaching = capabilities.supportsPromptCaching;
  }

  private isStrictK3Adapter(adapter: ModelAdapter): boolean {
    return isStrictKimiK3Adapter(adapter);
  }

  private buildInvocationOptions(
    signal?: AbortSignal,
    invocationContext?: RunInvocationContext,
    messages: Message[] = this.session.getMessages(),
    tools = this.registry.getModelToolDefinitions(),
    extraSystemInstruction?: string,
  ): StreamOptions | undefined {
    const options: StreamOptions = {
      ...(this.reasoningMode === 'disabled' && this.maxIterations === 1 && !tools.length
        ? { reasoningMode: this.reasoningMode } : {}),
      ...(this.responseFormat === 'json_object' && this.maxIterations === 1 && !tools.length
        ? { responseFormat: this.responseFormat } : {}),
      ...(signal ? { signal } : {}),
      ...(invocationContext?.cacheKey
        ? { cacheKey: invocationContext.cacheKey }
        : {}),
    };

    if (!this.supportsPromptCaching) {
      return Object.keys(options).length > 0 ? options : undefined;
    }

    const toolDefinitions = tools
      .slice()
      .sort((left, right) => left.name.localeCompare(right.name));

    // Use segments for multi-block system prompt cache boundary if available.
    const snapshot = this.promptSnapshot;
    const systemSegments = snapshot?.segments
      .filter((seg) => seg.key !== 'memory_summary')
      .filter((seg) => seg.text)
      .map((seg) => ({ text: seg.text, cacheable: seg.cacheable }));

    const systemPromptInput = systemSegments && systemSegments.length >= 1
      ? (extraSystemInstruction ? [...systemSegments, { text: extraSystemInstruction, cacheable: false }] : systemSegments)
      : (extraSystemInstruction ? `${this.systemPrompt}\n\n${extraSystemInstruction}` : this.systemPrompt);

    return {
      ...options,
      promptCache: buildPromptCacheSegments(
        systemPromptInput,
        toolDefinitions,
        messages,
      ),
    };
  }

  private buildToolExecutionContext(signal?: AbortSignal): ToolExecutionContext {
    const toolDefinitions = this.registry.getModelToolDefinitions()
      .slice()
      .sort((left, right) => left.name.localeCompare(right.name));

    const strictK3 = this.isStrictK3Adapter(this.adapter);
    const stageView=prepareCompoundRootIntentStageView(this.session);
    const messages = stageView.messages.map((message) => ({
      role: message.role,
      content: message.content
        .filter((block) => !strictK3 || block.type !== 'thinking')
        .map((block) => ({ ...block })),
    }));
    const session = this.session.exportSnapshot();
    // Approval checkpoints belong to the host, never to a tool or provider context.
    if(strictK3){
      delete session.toolBatch;delete (session as typeof session & {model?:string}).model;
      // File stores materialize absent optional ledgers as undefined. Active ledgers
      // still fail the strict projection rather than being silently discarded.
      for(const key of ['intentDelegation','skillEval','skillExecution'] as const)if(session[key]===undefined)delete session[key];
    }
    if (strictK3 || stageView.active) {
      session.messages = structuredClone(messages);
    }
    const context: ToolExecutionContext = {
      taskId: this.taskId ?? session.sessionId,
      executionScope: this.executionScope,
      session,
      messages,
      systemPrompt: this.systemPrompt,
      toolDefinitions,
      promptSnapshot: this.promptSnapshot,
      ...(!strictK3 && this.supportsPromptCaching
        ? {
            promptCache: buildPromptCacheSegments(
              this.systemPrompt,
              toolDefinitions,
              messages,
            ),
          }
        : {}),
      signal,
    };
    return strictK3
      ? projectStrictToolExecutionContext(context)
      : context;
  }

  private emitVerificationGuardIfNeeded(
    input: string | MessageBlock[],
    toolCalls: TraceToolCall[],
    codeMutatingToolSeen: boolean,
    runId: string,
    onEvent: (event: AgentRuntimeEvent) => void,
  ): void {
    if (!codeMutatingToolSeen || !looksLikeCodeRequest(input)) {
      return;
    }

    const bundle = buildGuardTraceBundle(toolCalls);
    const decision = evaluateVerificationBeforeCompletionGuard({
      scope: { kind: 'code', confidence: 0.85 },
      bundle,
    });
    if (decision.ok) {
      return;
    }
    const event = decision.events[0];
    onEvent({
      type: 'guard_evaluated',
      runId,
      guardId: 'verification-before-completion',
      mode: decision.mode === 'block' ? 'blocked' : 'warned',
      category: typeof event?.data?.category === 'string' ? event.data.category : 'missing_verification',
      reason: decision.reason,
      action: decision.action,
    });
  }

  private async injectMemoryAfterCompact(): Promise<void> {
    if (!this.memoryStore) return;
    const snapshot = this.session.getPromptSnapshot();
    if (!snapshot?.memoryRefs?.length) return;

    const memories = await this.memoryStore.listRelevant({ cwd: snapshot.cwd, query: '' });
    const relevant = memories.filter((m) => snapshot.memoryRefs.includes(m.id));
    if (relevant.length === 0) return;

    const memText = relevant.map((m) => `- ${m.title}: ${m.summary}`).join('\n');
    const thresholdTokens = Math.floor(this.contextLimit * this.compactThreshold);
    const currentTokens = estimateTokens(this.session.getMessages());
    const headroomChars = Math.max(0, thresholdTokens - currentTokens) * 4;
    const reminderChars = Math.min(MAX_COMPACT_MEMORY_REMINDER_CHARS, headroomChars);
    const contentChars = reminderChars
      - COMPACT_MEMORY_REMINDER_PREFIX.length
      - COMPACT_MEMORY_REMINDER_SUFFIX.length;
    if (contentChars <= 0) return;

    const boundedMemory = memText.length > contentChars
      ? `${memText.slice(0, Math.max(0, contentChars - 1))}…`
      : memText;
    if (!boundedMemory) return;

    this.session.appendUserText(
      `${COMPACT_MEMORY_REMINDER_PREFIX}${boundedMemory}${COMPACT_MEMORY_REMINDER_SUFFIX}`,
    );
  }
}

function looksLikeCodeRequest(input: string | MessageBlock[]): boolean {
  const text = typeof input === 'string'
    ? input
    : input.map((block) => block.type === 'text' ? block.text : '').join('\n');
  return /(code|bug|test|tests|typescript|javascript|python|rust|go|编译|测试|代码|修复|修改|实现|src\/|\.ts\b|\.tsx\b|\.js\b|\.py\b)/iu.test(text);
}

function isCodeMutatingToolCall(toolName: string, input: Record<string, unknown>): boolean {
  const normalized = toolName.toLowerCase();
  if (normalized === 'edit' || normalized === 'write') {
    return typeof input.file_path === 'string' && /\.(ts|tsx|js|jsx|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|css|scss|json|ya?ml|toml|mjs|cjs)$/iu.test(input.file_path);
  }
  if (normalized === 'bash' && typeof input.command === 'string') {
    return /\b(apply_patch|sed\s+-i|perl\s+-pi|npm\s+run\s+build|tsc|cargo|go)\b/iu.test(input.command);
  }
  return false;
}

function buildGuardTraceBundle(toolCalls: TraceToolCall[]): TraceBundleV1 {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    bundleId: 'runtime_guard_verification',
    createdAt: now,
    source: { app: 'kteam-cli' },
    scope: { kind: 'session', sessionId: 'runtime' },
    environment: {},
    turns: [],
    events: [],
    toolCalls,
    approvals: [],
    tasks: [],
    agents: [],
    artifacts: [],
    memoryRefs: [],
    skillEvidence: [],
    recovery: [],
    crashes: [],
    redactions: [],
    attachments: [],
    summary: { toolCallCount: toolCalls.length },
  };
}
