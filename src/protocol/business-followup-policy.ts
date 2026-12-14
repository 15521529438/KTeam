import {z} from 'zod';
import {KTeamError} from '../errors.js';
import {noteSources,obstacleLabels,type FollowupChange,type FollowupEvent,type FollowupPlan,type FollowupRecord,type FollowupView,type FollowupWrite,type OutcomeView,type WorkSignal} from './business-followup.js';

const time=z.number().int().positive().max(8640000000000000);
const line=(length:number)=>z.string().trim().min(1).max(length);
const text=line(1000), obstacle=z.enum(Object.keys(obstacleLabels) as (keyof typeof obstacleLabels)[]);
const plan=z.strictObject({
 title:line(240),obstacle,dueAt:time,leadMinutes:z.number().int().min(0).max(43200),
 windowAt:time.optional(),alternative:text.optional(),cost:text.optional(),owner:line(80).optional()
}).refine(p=>p.windowAt===undefined||p.windowAt<=p.dueAt);
const change=z.discriminatedUnion('kind',[
 z.strictObject({kind:z.literal('plan'),plan}),
 z.strictObject({kind:z.literal('note'),text,
  source:z.enum(Object.keys(noteSources) as (keyof typeof noteSources)[]).optional(),
  impact:z.enum(['changed','conflict','unknown']).optional()}),
 z.strictObject({kind:z.literal('decide'),choice:z.enum(['prepare','wait','change']),text:text.optional()}),
 z.strictObject({kind:z.literal('take'),person:line(80),text}),
 z.strictObject({kind:z.literal('report'),text}),
 z.strictObject({kind:z.literal('reconcile'),result:z.enum(['not_done','done']),text}),
 z.strictObject({kind:z.literal('accept'),by:line(80),text,occurredAt:time}),
 z.strictObject({kind:z.literal('close'),result:z.enum(['missed','unverified']),text}),
 z.strictObject({kind:z.literal('correct'),text,obstacle})
]);
const write=z.strictObject({
 roomId:line(256),messageId:line(512),expectedRevision:z.number().int().nonnegative(),
 action:z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('create'),plans:z.array(plan).min(1).max(6)}),
  z.strictObject({kind:z.literal('add'),plan}),
  z.strictObject({kind:z.literal('stop')}),z.strictObject({kind:z.literal('resume')}),
  z.strictObject({kind:z.literal('update'),index:z.number().int().min(0).max(5),change})
 ])
});

export function parseFollowupWrite(value:unknown):FollowupWrite{
 const parsed=write.safeParse(value);
 if(!parsed.success)throw new KTeamError('followup_invalid');
 return parsed.data;
}

type Observation=Pick<OutcomeView,'original'|'plan'|'owner'|'report'|'decision'|'closed'|'accepted'|'obstacle'>;
const initial=(p:FollowupPlan):Observation=>({plan:p,original:p,obstacle:p.obstacle});
function update(row:Observation,event:FollowupChange){
 switch(event.kind){
  case 'note':
   if(event.impact){row.obstacle=event.impact;row.decision=undefined;}
   return;
  case 'plan': row.plan=event.plan;row.obstacle=event.plan.obstacle;row.decision=undefined;return;
  case 'decide': row.decision=event.choice;return;
  case 'take': row.owner=event.person;row.report=undefined;return;
  case 'report': row.report=event.text;return;
  case 'reconcile':
   row.obstacle='clear';row.decision=undefined;
   if(event.result==='done')row.report=event.text;
   else {row.report=undefined;row.owner=undefined;}
   return;
  case 'accept': row.accepted={by:event.by,text:event.text,occurredAt:event.occurredAt};return;
  case 'close':row.closed={result:event.result,text:event.text};return;
  case 'correct':
   // Reopening an overdue item cannot silently release a person who may still be working.
   if(row.report)row.owner=undefined;
   row.closed=undefined;row.obstacle=event.obstacle;row.accepted=undefined;
   row.report=undefined;row.decision=undefined;return;
 }
}

// No decision, participant name or free-text note is an instruction to execute a tool.
function guidance(row:Observation,signal:WorkSignal,stopped:boolean,now:number):OutcomeView {
 const {plan:p,original,report,owner,accepted,closed,obstacle:gap,decision}=row;
 const windowLost=p.windowAt!==undefined&&now>=p.windowAt;
 const decideAt=Math.min(p.windowAt??p.dueAt,p.dueAt)-p.leadMinutes*60_000;
 const missed=now>=p.dueAt;
 const leadLost=now>decideAt&&p.leadMinutes>0;
 const uncertain=signal==='unknown'||signal==='unavailable';
 const needsCheck=uncertain||gap==='unknown';
 const hold=!!closed||needsCheck||signal==='active'||!!owner||!!report;
 const due=!stopped&&!accepted&&!closed&&now>=decideAt;
 let allowed:OutcomeView['allowed']=['note'];
 let status='跟进中',recommendation='',question='',preparation='',resumeWhen='';
 const invalidPath=needsCheck||hold||stopped||!!accepted||leadLost||windowLost||missed||gap==='changed'||gap==='conflict';
 const alternative=invalidPath?'':(p.alternative||'保留原安排，等必要条件确认后再推进。');
 let consequence=needsCheck?'重复办理可能造成两次提交。':missed?'原截止时间已过。核对实际结果，不自动改期。':
  windowLost?'原备选窗口已过。重新核实剩余时间。':p.cost||'继续等待会压缩执行和纠错时间。';
 if(stopped){
  allowed=[];status='已停止跟进';recommendation='仅停止本人跟进。原工作和已经提交的操作不受影响。';
  consequence='';resumeWhen='重新开启后按当前依据核对。';
 }else if(closed){
  if(!uncertain&&signal!=='active')allowed.push('correct');
  status=closed.result==='missed'?'已记录未达':'无法核实';
  recommendation='已结束本项提醒，保留原目标和已有记录。';
  consequence='';resumeWhen='有新依据时更正本项，再核对原结果。';
 }else if(accepted){
  if(!uncertain&&signal!=='active')allowed.push('correct');
  status=needsCheck?'已记录验收 · 原工作待核对':accepted.occurredAt<=original.dueAt?'已记录按期达成':'已记录迟达';
  recommendation=needsCheck?'保留原验收记录。原工作仍有结果未核清，不要重复办理。':'本人已记录本项验收。其他目标仍按各自条件核对。';
  consequence='';resumeWhen='若收到退回或更正，请单独更正本项。';
 }else if(needsCheck){
  if(!uncertain&&signal!=='active')allowed.push('reconcile');
  status='结果待核对';
  recommendation=signal==='unavailable'?'原工作暂时无法核实。稍后重新读取，勿换人重做。':'先查原操作和接收方记录，不要重发、重做或改派。';
  preparation='整理原操作时间、对象和版本，仅核对已有结果。';
  question='关于“'+p.title+'”，原操作是否已生效？请只核对已有凭据，不重复办理。';
  resumeWhen=uncertain?'原工作结果明确后再检查。':'核实已生效，或确定未执行且没有在途影响后再继续。';
 }else if(report){
  status='已回报 · 待验收';
  if(signal!=='active')allowed.push('accept','correct');
  recommendation='核对本次对象、期间、版本和接收方认可。仅有回报不能算达成。';
  preparation='保留回报与原目标的差异。不要重复催交。';
  question='“'+p.title+'”对应哪次交付，谁在什么时候确认符合要求？';
  resumeWhen=signal==='active'?'等原工作返回后核对。':'收到合格确认后记录验收，收到退回则更正。';
 }else if(owner||signal==='active'){
  if(owner&&signal!=='active')allowed.push('report');
  if(owner&&signal!=='active')allowed.push('reconcile');
  status=owner?'已记录接手':'原工作进行中';
  recommendation=owner?owner+' 已接手本项。先等回报，不能仅凭超时改派。':'原工作仍在进行，先核对已有执行，不要重复安排。';
  preparation='准备验收清单，确认交付对象、截止时间和回传方式。';
  question='请核对“'+p.title+'”目前做到哪一步，已有结果或仍缺什么？';
  resumeWhen='按约定收回结果。若确认原执行已停且无未知影响，再另行安排。';
 }else{
  allowed.push('plan','decide','take','report');
  const contact=p.owner?'请先与'+p.owner+'核实，':'';
  const responses = {
   clear:['核对达标条件，先准备无需等待的部分。','这项结果由谁验收，按什么标准确认？','列出可先做的准备和验收依据。'],
   facts:['只补会改变下一步的事实，不要求转发整段记录。','对方确认的是哪一步，哪些仍未确认？','列出已知条件、尚缺事实和不依赖它的工作。'],
   conflict:['保留不同说法，暂停有争议的部分。','本次适用哪一个决定，由谁确认，何时生效？','整理两种选择各自的影响，请有权人裁决。'],
   permission:['暂缓需要许可的步骤，继续不依赖该许可的准备。','需要谁确认许可，预计何时可以使用？','准备不含受限资料的样例与核对清单。'],
   owner:['先确认有人接受，不能把被提及当作接单。','能否接手这一步？请明确范围、完成时间和回报方式。','准备一份可转交的说明，注明范围和验收条件。'],
   manual:['把必须现场办理的部分交给有资格的人。','能否办理这一步，并在完成后带回核实结果？','列出操作范围、所需材料和最少回传信息。'],
   decision:['先保留可逆选择，请有决定权的人确认取舍。','优先保住哪项结果，愿意接受哪些代价？','准备两种安排及各自可能错过的时点。'],
   offline:['先确认原操作没有生效，再考虑人工办理。','原操作是否有在途或已生效的记录？','只准备离线材料，结果不明时先对账。'],
   unknown:['先核对已有结果。','原操作是否已生效？','整理已有凭据。'],
   returned:['针对退回原因修订，保留原版本。','哪项标准没有满足，修订后由谁复核？','整理不符合项和需要核验的新版内容。'],
   changed:['重新核对变化影响的部分，旧决定不能自动沿用。','这次更改影响哪一步，原安排中还有什么仍有效？','保留仍有效的成果，列出待修订的部分。']
  } satisfies Record<keyof typeof obstacleLabels,[string,string,string]>;
  [recommendation,question,preparation]=responses[gap];
  if((windowLost||leadLost||missed)&&(gap==='manual'||gap==='owner')){
   recommendation='先核对原安排是否有效，确认无人正在办理后再考虑接手。';
   question='当前是否已有人办理或提交，剩余时间还够吗？请先核实，暂不重复办理。';
  }
  question=contact+'关于“'+p.title+'”，'+question;
  status=gap==='clear'?'跟进中':obstacleLabels[gap];
  if(decision==='change'){status='调整待确认';recommendation='原目标继续保留。先取得约定各方的明确确认，另记新目标。';}
  if(decision==='wait'){status='等待新依据';recommendation='保留原安排，到约定时点再核对。';}
  if(decision==='prepare'&&!invalidPath){status='准备中';recommendation=preparation+' 尚未发出请求。';}
  if(windowLost||missed)recommendation='先确认可用时间和实际进展，旧方案不能直接沿用。'+recommendation;
  else if(leadLost)recommendation='预留时间已不足，先核实能否缩短等待或另约时间。'+recommendation;
  if(signal==='blocked'||signal==='review'){
   recommendation='原工作有未完成项，先查看原交接。'+recommendation;
   if(gap==='clear')status='原工作待核对';
  }else if(signal==='delivered'&&gap==='clear'){status='原工作已回传，待核实';}
  resumeWhen=missed?'有实际结果后按发生时间核对，不默认延期。':'条件有变化或到达检查时间时复核。';
 }
 if(!stopped&&!closed&&!accepted&&missed&&!needsCheck&&signal!=='active')allowed.push('close');
 return {...row,status,due,decideAt,hold,needsCheck,recommendation,alternative,consequence,question,preparation,resumeWhen,allowed};
}

export function projectFollowup(record:FollowupRecord,signal:WorkSignal,now:number):FollowupView{
 const rows:Observation[]=[];
 let stopped=false;
 for(const {action} of record.events){
  switch(action.kind){
   case 'create':rows.push(...action.plans.map(initial));break;
   case 'add':rows.push(initial(action.plan));break;
   case 'stop':case 'resume':stopped=action.kind==='stop';break;
   case 'update':update(rows[action.index]!,action.change);break;
  }
 }
 return {...record,signal,stopped,outcomes:rows.map(row=>guidance(row,signal,stopped,now))};
}

export function applyFollowup(record:FollowupRecord|undefined,input:FollowupWrite,signal:WorkSignal,now:number):FollowupEvent[]{
 const {action}=input;
 if((record?.revision??0)!==input.expectedRevision||(!record)!==(action.kind==='create')||
   record&&(record.roomId!==input.roomId||record.messageId!==input.messageId))throw new KTeamError('followup_conflict',409);
 const current=record?projectFollowup(record,signal,now):undefined;
 if(action.kind==='resume'?!current?.stopped:current?.stopped)throw new KTeamError('followup_stopped',409);
 if(action.kind==='update'){
  const row=current?.outcomes[action.index],c=action.change;
  if(!row)throw new KTeamError('followup_invalid');
  if(!row.allowed.includes(c.kind)||(c.kind==='note'&&c.impact&&!row.allowed.includes('plan'))){
   if(row.accepted)throw new KTeamError('followup_already_accepted',409);
   if(row.needsCheck||signal==='active')throw new KTeamError('followup_reconcile_required',409);
   if(row.owner)throw new KTeamError('followup_already_taken',409);
   throw new KTeamError('followup_evidence_required',409);
  }
  if(c.kind==='accept'&&c.occurredAt>now)throw new KTeamError('followup_invalid');
  if(c.kind==='plan'&&c.plan.title!==row.original.title)throw new KTeamError('followup_original_locked',409);
 }
 if(action.kind==='add'||action.kind==='create'){
  const titles=action.kind==='create'?action.plans.map(p=>p.title):[...current!.outcomes.map(o=>o.plan.title),action.plan.title];
  if(titles.length>6)throw new KTeamError('followup_limit');
  if(new Set(titles).size!==titles.length)throw new KTeamError('followup_invalid');
 }
 const events=record?.events??[];
 if(events.length>=256&&action.kind!=='stop')throw new KTeamError('followup_limit');
 return [...events,{action,at:now}];
}
