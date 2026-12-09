/** Display metadata from accepted, room-scoped conversation reads. */
export const activityAge = 6_000;
export const activityCues = {
 'file-read':{symbol:'📂',label:'读取或查找文件',pose:'down'},
 'file-write':{symbol:'✎',label:'写入或编辑文件',pose:'down'},
 command:{symbol:'›_',label:'执行命令',pose:'down'},
 'web-search':{symbol:'🔎',label:'搜索网页',pose:'up'},
 'web-fetch':{symbol:'📄↓',label:'读取网页',pose:'down'},
 model:{symbol:'💭',label:'正在处理模型请求',pose:'up'},
 busy:{symbol:'⋯',label:'正在工作',pose:'front'},
 idle:{symbol:'zzz',label:'当前群组空闲',pose:'front'},
 attention:{symbol:'!',label:'等待确认或处理',pose:'front'},
 unknown:{symbol:'?',label:'状态待确认',pose:'front'},
 offline:{symbol:'–',label:'连接不可用',pose:'front'},
 group:{symbol:'…',label:'在群里发言',pose:'front'},
 peer:{symbol:'✉',label:'观察到单独消息往来',pose:'front'},
 done:{symbol:'✓',label:'当前操作完成',pose:'front'},
} as const;
export type ActivityCue = keyof typeof activityCues;
type Activity = {kind:ActivityCue;until?:number;receipt?:{id:string;at:number}};
type Trace = {id?:string;type?:string;name?:string;state?:string;botId?:string;startedAt?:string;finishedAt?:string};
type Job = {id:string;roomId:string;state:string;activeBotId?:string;execution?:{botId?:string;phase?:string;toolName?:string};toolTrace?:Trace[];toolTraceLimited?:boolean};
type Attention = {roomId?:string;sourceRoomId?:string;displayRoomId?:string;botId?:string;expiresAt?:number};
export type GroupWork = {jobs?:Job[];activeLimited?:boolean;approvals?:Attention[];questions?:Attention[]};
type GroupMessage = {messageId:string;roomId?:string;sender:{kind:string;logicalAgentId?:string};roomSequence:number;createdAt?:string;sourceRef?:{kind?:string};envelope?:unknown};
type Exchange = {id:string;originId:string;participantIds:string[];messageCount:number};
export type ActivityImpulse = {id:string;at:number;kind:'group'|'peer'|'done';bots:string[];exchangeId?:string};
export type GroupActivity = {members:readonly string[];work:Map<string,Activity>;complete:boolean;ready:boolean;impulses:ActivityImpulse[]};
export const emptyGroupActivity:GroupActivity = {members:[],work:new Map(),complete:false,ready:false,impulses:[]};

const tools = new Map<string,ActivityCue>([
 ['read','file-read'],['glob','file-read'],['grep','file-read'],
 ['write','file-write'],['edit','file-write'],['bash','command'],
 ['web_search','web-search'],['web_fetch','web-fetch'],
]);
const activeStates = new Set(['routing','running','stopping','waiting']);
const modelBoundary = new Set([
 'model_request_started','model_recovery','usage_updated','tool_started','tool_finished',
 'run_started','run_completed','run_failed','run_aborted','run_suspended','max_iterations_reached',
]);
const internalMessages = new Set(['aimp_event','aimp_l0','bot_private_message','assistant_relay','work_handoff','peer_exchange']);
export const recentActivity = (at:number,now:number)=>at<=now&&now-at<activityAge;
const time = (value?:string)=>value ? Date.parse(value) : NaN;
const relevantTrace = (event:Trace)=>event.type ? modelBoundary.has(event.type) : !!event.name;
const busy:Activity = {kind:'busy'};

function jobActivity(job:Job,botId:string,now:number):Activity {
 if(job.state==='stopping'||job.state==='waiting'||job.toolTraceLimited||
    job.activeBotId!==botId||job.execution?.botId!==botId)return busy;
 const last = job.toolTrace?.slice().reverse().find(event=>event.botId===botId&&relevantTrace(event));
 if(!last)return busy;
 const at=time(last.startedAt);
 if(job.execution.phase==='model'&&last.type==='model_request_started'&&recentActivity(at,now))
  return {kind:'model',until:at+activityAge};
 if(job.execution.phase!=='tool'||job.execution.toolName!==last.name)return busy;
 const kind=tools.get(last.name??'');
 if(!kind)return busy;
 const finished=time(last.finishedAt);
 if(last.type==='tool_finished'&&last.id&&last.state==='completed'&&recentActivity(finished,now))
  return {kind:'busy',receipt:{id:job.id+'/'+last.id,at:finished}};
 if((last.type==='tool_started'||!last.type)&&last.state==='running'&&recentActivity(at,now))
  return {kind,until:at+activityAge};
 return busy;
}

export function groupWorkActivity(roomId:string,members:ReadonlySet<string>,work:GroupWork,now:number){
 const activity=new Map<string,Activity>();
 for(const job of work.jobs??[]){
  const id=job.activeBotId??(job.state==='routing'?job.execution?.botId:undefined);
  if(job.roomId!==roomId||!id||!members.has(id)||!activeStates.has(job.state))continue;
  // Overlapping jobs or a truncated active page cannot establish this member's current tool.
  activity.set(id,activity.has(id)||work.activeLimited?busy:jobActivity(job,id,now));
 }
 for(const action of [...work.approvals??[],...work.questions??[]]){
  const id=action.botId;
  if((action.displayRoomId??action.roomId??action.sourceRoomId)===roomId&&id&&members.has(id)&&
     (action.expiresAt===undefined||action.expiresAt>now))
   activity.set(id,{kind:'attention',until:action.expiresAt});
 }
 return activity;
}

export function groupMessageImpulses(roomId:string,members:ReadonlySet<string>,messages:readonly GroupMessage[],
 after:number,now:number,seen:Set<string>,live:boolean){
 const impulses:ActivityImpulse[]=[];
 for(const message of messages){
  const id=message.sender.logicalAgentId;
  if(message.roomId!==roomId||message.sender.kind!=='agent'||!id||!members.has(id)||
     message.envelope||internalMessages.has(message.sourceRef?.kind??'')||seen.has(message.messageId))continue;
  seen.add(message.messageId);
  if(seen.size>256)seen.delete(seen.values().next().value!);
  const at=time(message.createdAt);
  if(live&&message.roomSequence>after&&recentActivity(at,now))
   impulses.push({id:'message/'+message.messageId,kind:'group',at,bots:[id]});
 }
 return impulses.slice(-2);
}

export function peerActivity(previous:Exchange|undefined,next:Exchange,members:ReadonlySet<string>,now:number):ActivityImpulse|undefined {
 const [first,second]=next.participantIds;
 if(!previous||previous.id!==next.id||previous.originId!==next.originId||
    !Number.isSafeInteger(next.messageCount)||!(next.messageCount>previous.messageCount)||
    next.participantIds.length!==2||previous.participantIds.length!==2||
    !first||!second||first===second||!members.has(first)||!members.has(second)||
    !previous.participantIds.includes(first)||!previous.participantIds.includes(second))return;
 return {id:'exchange/'+next.id+'/'+next.messageCount,exchangeId:next.id,kind:'peer',at:now,bots:[first,second]};
}

export function activityForBot(frame:GroupActivity,id:string,connection:'online'|'offline'|'unknown',now:number):ActivityCue {
 const activity=frame.work.get(id);
 if(activity?.kind==='attention'&&(activity.until===undefined||now<activity.until))return 'attention';
 if(connection==='offline')return 'offline';
 if(!frame.ready)return 'unknown';
 if(activity&&activity.kind!=='attention')return activity.until===undefined||now<activity.until?activity.kind:'busy';
 return frame.complete&&connection==='online'?'idle':'unknown';
}
