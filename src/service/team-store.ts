import {chargeWork,settleWork} from './root-budget.js';
import {captureApproval} from './tool-lifecycle.js';
import {stagedDeliveryEnabled} from './staged-delivery.js';
import {installViewRevisions} from './view-revisions.js';
import {workPage,projectGeneratedFiles} from './work-projection.js';
import {calendarWindow} from '../runtime/calendar.js';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {KTeamError} from '../errors.js';
import {randomUUID} from 'node:crypto';

export interface Binding {botId:string;modelId:string;fingerprint:string;model:string;revision:number;kind:'xiaok-hosted'|'local-native'}
export interface TeamSettings {roomId:string;goal:string;mode:'auto'|'mentions';paused:boolean;quiet:boolean;revision:number;maxRuns:number;dailyCalls:number;kind?:'assistant'|'direct'|'group'|'peer';delivery?:'external-agent';goalConfirmed?:boolean;lastGoalOperation?:string}
export class TeamStore {
 private db:DatabaseSync;private transactionDepth=0;
 transaction<T>(fn:()=>T):T{if(this.transactionDepth)return fn();this.db.exec('BEGIN IMMEDIATE');this.transactionDepth++;try{const result=fn();this.db.exec('COMMIT');return result;}catch(error){this.db.exec('ROLLBACK');throw error;}finally{this.transactionDepth--;}}
 constructor(readonly root:string,onViewChange?:()=>void){
  this.db=new DatabaseSync(join(root,'team-extensions.sqlite'));
  this.db.exec('PRAGMA busy_timeout=3000');
  this.db.exec(`CREATE TABLE IF NOT EXISTS bot_bindings(bot_id TEXT PRIMARY KEY,value_json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS team_settings(room_id TEXT PRIMARY KEY,value_json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS team_jobs(id TEXT PRIMARY KEY,room_id TEXT NOT NULL,origin_id TEXT NOT NULL,state TEXT NOT NULL,value_json TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS team_jobs_origin ON team_jobs(room_id,origin_id);
   CREATE TABLE IF NOT EXISTS team_call_budgets(day TEXT PRIMARY KEY,calls INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS team_seen(room_id TEXT NOT NULL,sequence INTEGER NOT NULL,PRIMARY KEY(room_id,sequence));
   CREATE TABLE IF NOT EXISTS team_outbox(id TEXT PRIMARY KEY,room_id TEXT NOT NULL,intent_hash TEXT NOT NULL,envelope_json TEXT,state TEXT NOT NULL,origin_id TEXT);
   CREATE TABLE IF NOT EXISTS product_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS product_operations(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,value_json TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS composer_upload_scope ON product_operations(json_extract(value_json,'$.roomId'),json_extract(value_json,'$.createdAt')) WHERE id GLOB 'composer-upload:*';
   CREATE INDEX IF NOT EXISTS generated_file_bot_scope ON product_operations(json_extract(value_json,'$.roomId'),json_extract(value_json,'$.botId'),json_extract(value_json,'$.createdAt'),id) WHERE id GLOB 'generated-file:*';
   CREATE INDEX IF NOT EXISTS generated_file_scope ON product_operations(json_extract(value_json,'$.roomId'),json_extract(value_json,'$.createdAt'),id) WHERE id GLOB 'generated-file:*';
   CREATE INDEX IF NOT EXISTS work_input_scope ON product_operations(json_extract(value_json,'$.roomId'),json_extract(value_json,'$.createdAt')) WHERE id GLOB 'work-input:*';
   CREATE INDEX IF NOT EXISTS skill_learning_scope ON product_operations(json_extract(value_json,'$.botId'),json_extract(value_json,'$.roomId'),json_extract(value_json,'$.createdAt')) WHERE id GLOB 'skill-learning:*';
   CREATE INDEX IF NOT EXISTS model_attempt_job ON product_operations(json_extract(value_json,'$.jobId'))
    WHERE id GLOB 'request-attempt:*' AND json_extract(value_json,'$.counted')=1 AND json_extract(value_json,'$.witness.phase')='responded';
   CREATE INDEX IF NOT EXISTS notification_claim_time ON product_operations(json_extract(value_json,'$.claimedAt')) WHERE id GLOB 'desktop-notification:*';
   CREATE TABLE IF NOT EXISTS agent_deliveries(bot_id TEXT NOT NULL,room_id TEXT NOT NULL,origin_id TEXT NOT NULL,reads INTEGER NOT NULL,PRIMARY KEY(bot_id,room_id,origin_id));
   CREATE TABLE IF NOT EXISTS agent_reply_outbox(id TEXT PRIMARY KEY,link_id TEXT NOT NULL,room_id TEXT NOT NULL,hash TEXT NOT NULL,state TEXT NOT NULL,value_json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS team_proposals(id TEXT PRIMARY KEY,room_id TEXT NOT NULL,run_id TEXT NOT NULL,reply_id TEXT,value_json TEXT NOT NULL);`);
  if(!this.state('harness-budget-v1')){this.db.prepare("UPDATE team_settings SET value_json=json_set(value_json,'$.maxRuns',128,'$.dailyCalls',1000,'$.revision',coalesce(json_extract(value_json,'$.revision'),0)+1) WHERE json_extract(value_json,'$.maxRuns')=6 AND json_extract(value_json,'$.dailyCalls')=20").run();this.setState('harness-budget-v1',true);}
  this.db.prepare("UPDATE team_jobs SET state='noop',value_json=json_set(value_json,'$.state','noop','$.reason','legacy_goal_gate_retired') WHERE state='awaiting_goal'").run();
  installViewRevisions(this.db);
  if(onViewChange){
   // Only this owner's connection has the callback. No persisted dependency on it.
   this.db.function('notify_view_change',()=>{onViewChange();return 0;});
   for(const event of ['INSERT','UPDATE'])this.db.exec(`CREATE TEMP TRIGGER wake_view_${event} AFTER ${event} ON main.view_revisions
     WHEN NEW.scope='global' BEGIN SELECT notify_view_change(); END`);
  }
 }
 stateEntries(prefix:string){return this.db.prepare('SELECT key,value_json FROM product_state WHERE substr(key,1,?)=?').all(prefix.length,prefix).map(r=>({key:String(r.key),value:JSON.parse(String(r.value_json))}));}
 resetSourceGates(){this.db.prepare("UPDATE product_state SET value_json='null' WHERE substr(key,1,16)='source-changing:'").run();}
 setState(key:string,value:unknown){this.db.prepare('INSERT INTO product_state VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key,JSON.stringify(value));}
 agentPickups(roomId:string,ids:Set<string>){
  if(!ids.size)return [];
  return this.db.prepare(`SELECT origin_id AS originId,bot_id AS botId FROM agent_deliveries
   WHERE room_id=? AND origin_id IN (SELECT value FROM json_each(?))`).all(roomId,JSON.stringify([...ids])) as {originId:string;botId:string}[];
 }
 agentDelivery(botId:string,roomId:string,originId:string){this.db.prepare('INSERT INTO agent_deliveries VALUES(?,?,?,1) ON CONFLICT(bot_id,room_id,origin_id) DO UPDATE SET reads=reads+1').run(botId,roomId,originId);return Number(this.db.prepare('SELECT reads FROM agent_deliveries WHERE bot_id=? AND room_id=? AND origin_id=?').get(botId,roomId,originId)?.reads??0);}
 agentReply(id:string):any{const row=this.db.prepare('SELECT value_json FROM agent_reply_outbox WHERE id=?').get(id);return row?JSON.parse(String(row.value_json)):null;}
 prepareAgentReply(value:any){const prior=this.agentReply(value.id);if(prior&&prior.hash!==value.hash)throw new KTeamError('agent_reply_conflict',409);if(!prior)this.db.prepare('INSERT INTO agent_reply_outbox VALUES(?,?,?,?,?,?)').run(value.id,value.linkId,value.roomId,value.hash,'pending',JSON.stringify({...value,state:'pending'}));return prior;}
 completeAgentReply(id:string,messageId:string){const value=this.agentReply(id);if(!value)throw new KTeamError('agent_reply_not_found');const next={...value,state:'sent',messageId};this.db.prepare("UPDATE agent_reply_outbox SET state='sent',value_json=? WHERE id=?").run(JSON.stringify(next),id);return next;}
 rejectAgentReply(id:string,code:string){const value=this.agentReply(id);const next={...value,state:'rejected',code};this.db.prepare("UPDATE agent_reply_outbox SET state='rejected',value_json=? WHERE id=?").run(JSON.stringify(next),id);return next;}
 pendingAgentReplies(linkId:string):any[]{return this.db.prepare("SELECT value_json FROM agent_reply_outbox WHERE link_id=? AND state='pending'").all(linkId).map(row=>JSON.parse(String(row.value_json)));}
 state<T=any>(key:string):T|null{const row=this.db.prepare('SELECT value_json FROM product_state WHERE key=?').get(key);return row?JSON.parse(String(row.value_json)):null;}
 stateOnce(key:string,value:unknown){this.db.prepare('INSERT OR IGNORE INTO product_state VALUES(?,?)').run(key,JSON.stringify(value));return this.state(key);}
 installationId():string{return this.stateOnce('installation-id',randomUUID()) as string;}
 peerContacts(roomId:string,originIds?:string[]):any[]{if(originIds?.length===0)return [];return this.db.prepare("SELECT o.value_json FROM product_operations o JOIN team_jobs j ON j.id=json_extract(o.value_json,'$.rootJobId') WHERE substr(o.id,1,12)='bot-contact:' AND j.room_id=?"+(originIds?' AND j.origin_id IN ('+originIds.map(()=>'?').join(',')+')':'')+' ORDER BY o.rowid').all(roomId,...(originIds??[])).map(row=>JSON.parse(String(row.value_json)));}
 sentRelays(roomId:string,originIds:string[]):any[]{
  if(!originIds.length)return [];
  const keys=originIds.map(()=>'?').join(',');
  return this.db.prepare("SELECT o.value_json,j.origin_id AS originId,json_extract(j.value_json,'$.createdAt') AS createdAt FROM product_operations o JOIN team_jobs j ON j.id=json_extract(o.value_json,'$.sourceJobId') WHERE o.id GLOB 'master-relay:*' AND j.room_id=? AND j.origin_id IN ("+keys+") AND json_extract(o.value_json,'$.status')='sent' ORDER BY o.rowid").all(roomId,...originIds).map(row=>({...JSON.parse(String(row.value_json)),originId:row.originId,createdAt:row.createdAt}));
 }
 workingBotIds():string[]{return this.db.prepare("SELECT DISTINCT json_extract(value_json,'$.activeBotId') AS bot FROM team_jobs WHERE state IN ('routing','running','stopping') AND json_extract(value_json,'$.activeBotId') IS NOT NULL").all().map(row=>String(row.bot));}
 learningRecords(botId:string,roomId:string):any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'skill-learning:*' AND json_extract(value_json,'$.botId')=? AND json_extract(value_json,'$.roomId')=? ORDER BY json_extract(value_json,'$.createdAt') DESC LIMIT 100").all(botId,roomId).map(row=>JSON.parse(String(row.value_json)));}
 learningPendingCount(botId:string,roomId:string){return Number(this.db.prepare("SELECT count(*) AS n FROM product_operations WHERE id GLOB 'skill-learning:*' AND json_extract(value_json,'$.botId')=? AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.status') IN ('proposed','applying','reverting','unknown')").get(botId,roomId)?.n??0);}
 notificationAttempts():any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'desktop-notification:*' ORDER BY json_extract(value_json,'$.claimedAt') DESC LIMIT 20").all().map(row=>JSON.parse(String(row.value_json)));}
 notificationAttemptCount(since:number,kind?:string){return Number(this.db.prepare("SELECT count(*) AS n FROM product_operations WHERE id GLOB 'desktop-notification:*' AND json_extract(value_json,'$.claimedAt')>? AND (? IS NULL OR json_extract(value_json,'$.kind')=?)").get(since,kind??null,kind??null)?.n??0);}
 operationsWithPrefix(prefix:string):any[]{return this.db.prepare('SELECT value_json FROM product_operations WHERE substr(id,1,?)=? ORDER BY rowid DESC').all(prefix.length,prefix).map(row=>JSON.parse(String(row.value_json)));}
 recipeImports():any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'recipe-import:*' ORDER BY rowid DESC LIMIT 10").all().map(row=>JSON.parse(String(row.value_json)));}
 generatedFileSources(row=0,index=-1):any[]{return this.db.prepare("SELECT j.rowid AS source_row,e.key AS source_index,j.id,j.room_id,json_extract(j.value_json,'$.createdAt') AS created_at,json_extract(j.value_json,'$.activeBotId') AS bot_id,json_extract(j.value_json,'$.task.taskRef') AS task_ref,e.value AS event FROM team_jobs j,json_each(j.value_json,'$.toolTrace') e WHERE (j.rowid>? OR j.rowid=? AND e.key>?) AND json_extract(e.value,'$.state')='completed' AND json_extract(e.value,'$.name') IN ('mcp__report-renderer__render_report','mcp__slide-renderer__render_slide','write','edit') AND json_type(e.value,'$.file')='object' ORDER BY j.rowid,e.key LIMIT 100").all(row,row,index).map(r=>({...r,event:JSON.parse(String(r.event))}));}
 hasGeneratedFiles(roomId:string,jobId:string){return !!this.db.prepare("SELECT 1 FROM product_operations WHERE id GLOB 'generated-file:*' AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.facts.jobId')=? LIMIT 1").get(roomId,jobId);}
 generatedFileRecords(roomId:string,before?:{at:number;id:string},botId?:string):any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'generated-file:*' AND json_extract(value_json,'$.roomId')=?"+(botId?" AND json_extract(value_json,'$.botId')=?":"")+(before?" AND (json_extract(value_json,'$.createdAt')<? OR json_extract(value_json,'$.createdAt')=? AND id<?)":"")+" ORDER BY json_extract(value_json,'$.createdAt') DESC,id DESC LIMIT 21").all(roomId,...(botId?[botId]:[]),...(before?[before.at,before.at,before.id]:[])).map(r=>JSON.parse(String(r.value_json)));}
 generatedFileCount(roomId:string,botId:string){return Number(this.db.prepare("SELECT count(*) AS n FROM product_operations WHERE id GLOB 'generated-file:*' AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.botId')=?").get(roomId,botId)?.n??0);}
 artifactReviewBaseline(roomId:string,pathKey:string,jobIds:string[],sha256:string):{content:string;sha256:string}|undefined{
  const row=this.db.prepare(`SELECT o.value_json FROM product_operations o WHERE o.id GLOB 'artifact-review:*'
   AND json_extract(o.value_json,'$.roomId')=? AND json_extract(o.value_json,'$.pathKey')=?
   AND json_extract(o.value_json,'$.sha256')<>?
   AND json_extract(o.value_json,'$.jobId') IN (SELECT value FROM json_each(?))
   AND (json_extract(o.value_json,'$.action')='accept' OR EXISTS (
    SELECT 1 FROM product_operations w WHERE w.id='work-input:'||json_extract(o.value_json,'$.inputId')
    AND json_extract(w.value_json,'$.status') IN ('queued','completed')))
   ORDER BY o.rowid DESC LIMIT 1`).get(roomId,pathKey,sha256,JSON.stringify(jobIds));
  return row ? JSON.parse(String(row.value_json)) : undefined;
 }
 generatedFilesForTool(roomId:string,toolCallId:string):any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'generated-file:*' AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.toolCallId')=? LIMIT 2").all(roomId,toolCallId).map(r=>JSON.parse(String(r.value_json)));}
 operations():any[]{return this.db.prepare('SELECT value_json FROM product_operations ORDER BY rowid DESC LIMIT 100').all().map(row=>JSON.parse(String(row.value_json)));}
 operation(id:string):any{const row=this.db.prepare('SELECT value_json FROM product_operations WHERE id=?').get(id);return row?JSON.parse(String(row.value_json)):null;}
 expireAssistNoteReceipts(until:number){
  this.db.prepare("DELETE FROM product_operations WHERE id GLOB 'assist-note:*' AND json_extract(value_json,'$.savedAt')<=?").run(until);
 }
 saveOperation(value:any,expectedRevision:number){
  if(value.id.startsWith('tool-approval:'))value=captureApproval(this,value,expectedRevision?this.operation(value.id):null);
  const next={...value,revision:expectedRevision+1};
  if(expectedRevision===0){const result=this.db.prepare('INSERT OR IGNORE INTO product_operations VALUES(?,?,?)').run(value.id,next.revision,JSON.stringify(next));if(result.changes!==1)throw new KTeamError('operation_conflict',409);}
  else if(this.db.prepare('UPDATE product_operations SET revision=?,value_json=? WHERE id=? AND revision=?').run(next.revision,JSON.stringify(next),value.id,expectedRevision).changes!==1)throw new KTeamError('operation_conflict',409);
  return next;
 }
 proposal(id:string):any{const row=this.db.prepare('SELECT value_json FROM team_proposals WHERE id=?').get(id);return row?JSON.parse(String(row.value_json)):null;}
 proposalForRun(runId:string):any{const row=this.db.prepare('SELECT value_json FROM team_proposals WHERE run_id=? ORDER BY rowid LIMIT 1').get(runId);return row?JSON.parse(String(row.value_json)):null;}
 saveProposal(value:any){const previous=this.proposal(value.id);if(previous&&previous.hash!==value.hash)throw new KTeamError('proposal_changed',409);this.db.prepare('INSERT OR IGNORE INTO team_proposals VALUES(?,?,?,NULL,?)').run(value.id,value.roomId,value.runId,JSON.stringify(value));return previous??value;}
 proposals(roomId?:string):any[]{return this.db.prepare('SELECT value_json,reply_id FROM team_proposals '+(roomId?'WHERE room_id=? ':'')+'ORDER BY rowid DESC LIMIT 100').all(...(roomId?[roomId]:[])).map(row=>({...JSON.parse(String(row.value_json)),replyId:row.reply_id??null}));}
 attachProposals(runId:string,messageId:string){this.db.prepare('UPDATE team_proposals SET reply_id=? WHERE run_id=? AND reply_id IS NULL').run(messageId,runId);}
 proposalsForMessage(messageId:string):any[]{return this.db.prepare('SELECT value_json FROM team_proposals WHERE reply_id=?').all(messageId).map(row=>JSON.parse(String(row.value_json)));}
 switchSource(botId:string,binding:Binding|null,driver?:string){
  return this.transaction(()=>{
   const prior=this.binding(botId);if(!binding&&prior)this.setState('system-binding:'+botId,prior);
   const modelSwitch=prior?.kind==='xiaok-hosted'&&binding?.kind==='xiaok-hosted';
   if(binding)this.bind(binding);else this.db.prepare('DELETE FROM bot_bindings WHERE bot_id=?').run(botId);
   for(const row of this.db.prepare("SELECT key,value_json FROM product_state WHERE key LIKE 'conversation:%'").all()){
    const value=JSON.parse(String(row.value_json));let changed=false;value.members=value.members.map((m:any)=>{if(m.botId!==botId)return m;changed=true;return binding?{...m,modelId:binding.modelId,model:binding.model,fingerprint:binding.fingerprint,bindingRevision:binding.revision,existing:true,unbound:false,external:undefined}:{...m,modelId:'',model:'原Agent会话',fingerprint:'none',bindingRevision:undefined,existing:true,unbound:true,external:{driver}};});
    if(!changed)continue;
    this.setState(String(row.key),value);
    const roomId=String(row.key).slice('conversation:'.length),settings=this.settings(roomId);
    const delivery=value.members.every((m:any)=>!this.binding(m.botId))?'external-agent':undefined;
    if(settings&&(!modelSwitch||settings.delivery!==delivery))this.configure({...settings,delivery},settings.revision);
   }
   if(modelSwitch){
    // Rebind definitions atomically. Running work keeps its own execution binding.
    for(const routine of this.operationsWithPrefix('routine:')){
     const captured=routine.captured;
     if(routine.deletedAt||routine.botId!==botId||captured?.bindingRevision!==prior.revision||
      captured.bindingModelId!==prior.modelId||captured.bindingFingerprint!==prior.fingerprint)continue;
     this.saveOperation({...routine,captured:{...captured,bindingRevision:binding.revision,
      bindingModelId:binding.modelId,bindingFingerprint:binding.fingerprint}},routine.revision);
    }
   }
  });
 }
 binding(botId:string):Binding|null{const row=this.db.prepare('SELECT value_json FROM bot_bindings WHERE bot_id=?').get(botId);return row?JSON.parse(String(row.value_json)):null;}
 bindingsForModel(modelId:string):Binding[]{return this.db.prepare("SELECT value_json FROM bot_bindings WHERE json_extract(value_json,'$.modelId')=?").all(modelId).map(row=>JSON.parse(String(row.value_json)));}
 bind(value:Binding){this.db.prepare('INSERT INTO bot_bindings VALUES(?,?) ON CONFLICT(bot_id) DO UPDATE SET value_json=excluded.value_json').run(value.botId,JSON.stringify(value));return value;}
 workPaused(){return this.state<boolean>('all-work-paused')===true;}
 hasUnconfirmedFleetStops(){return !!this.db.prepare("SELECT 1 FROM team_jobs WHERE json_extract(value_json,'$.stopCause')='fleet' AND (json_extract(value_json,'$.stopResultUnknown')=1 OR state='unknown' OR json_extract(value_json,'$.failure.code') IN ('native_stop_unconfirmed','harness_runtime_close_failed')) LIMIT 1").get();}
 settings(roomId:string):TeamSettings|null{const row=this.db.prepare('SELECT value_json FROM team_settings WHERE room_id=?').get(roomId);return row?JSON.parse(String(row.value_json)):null;}
 configure(value:TeamSettings,expectedRevision:number){const previous=this.settings(value.roomId);if((previous?.revision??0)!==expectedRevision)throw new KTeamError('team_revision_conflict',409);const next={...value,revision:expectedRevision+1};this.db.prepare('INSERT INTO team_settings VALUES(?,?) ON CONFLICT(room_id) DO UPDATE SET value_json=excluded.value_json').run(value.roomId,JSON.stringify(next));return next;}
 enqueueFollowup(value:any){const parentId=value.groupResponse?.sourceJobId??value.peer?.rootJobId??value.masterRelay?.rootJobId;
  const parent=parentId?this.job(parentId):undefined;
  const job={...(parent?.stagedDelivery||parent?.stagedDraftPrivate?{stagedDraftPrivate:true}:{}),scopeRevision:this.settings(value.roomId)?.revision,...value,state:this.settings(value.roomId)?.paused?'held':'queued',calls:0,createdAt:new Date().toISOString()};this.db.prepare('INSERT OR IGNORE INTO team_jobs VALUES(?,?,?,?,?)').run(job.id,job.roomId,job.originId,job.state,JSON.stringify(job));}
 enqueue(id:string,roomId:string,originId:string,dispatch?:unknown){const state=this.settings(roomId)?.paused?'held':'queued';this.db.prepare('INSERT OR IGNORE INTO team_jobs VALUES(?,?,?,?,?)').run(id,roomId,originId,state,JSON.stringify({id,roomId,originId,state,...(!dispatch&&stagedDeliveryEnabled(roomId)?{stagedDelivery:true}:{}),...(dispatch?{trigger:'codex-dispatch',codexDispatch:dispatch}:{}),scopeRevision:this.settings(roomId)?.revision,...(state==='held'?{reason:'team_paused'}:{}),calls:0,createdAt:new Date().toISOString()}));}
 private changePausedQueue(previous:TeamSettings,next:TeamSettings){
  const from=next.paused?'queued':'held',to=next.paused?'held':'queued';
  // An untouched job may follow a pause toggle, but never inherit an intervening configuration change.
  this.db.prepare(`UPDATE team_jobs SET state=?,value_json=
   CASE WHEN ?='held' THEN json_set(moved,'$.reason','team_paused') ELSE json_remove(moved,'$.reason') END
   FROM (SELECT id,json_set(CASE WHEN json_extract(value_json,'$.scopeRevision')=?
    AND json_extract(value_json,'$.claimedAt') IS NULL AND json_extract(value_json,'$.task') IS NULL
    AND json_extract(value_json,'$.executionScope') IS NULL
    THEN json_set(value_json,'$.scopeRevision',?) ELSE value_json END,'$.state',?) AS moved
    FROM team_jobs WHERE room_id=? AND state=?) AS affected WHERE team_jobs.id=affected.id`)
   .run(to,to,previous.revision,next.revision,to,next.roomId,from);
 }
 pause(roomId:string){
  this.db.exec('BEGIN IMMEDIATE');try{
   const previous=this.settings(roomId);if(!previous)throw new KTeamError('team_settings_not_found');
   const settings=this.configure({...previous,paused:true},previous.revision);
   this.changePausedQueue(previous,settings);
   this.db.exec('COMMIT');return settings;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 resume(roomId:string){
  this.db.exec('BEGIN IMMEDIATE');try{
   const previous=this.settings(roomId);if(!previous)throw new KTeamError('team_settings_not_found');
   const settings=this.configure({...previous,paused:false},previous.revision);
   this.changePausedQueue(previous,settings);
   this.db.exec('COMMIT');return settings;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 job(id:string):any{const row=this.db.prepare('SELECT value_json FROM team_jobs WHERE id=?').get(id);return row?JSON.parse(String(row.value_json)):null;}
 /** Follow only confirmed, same-room replacements of this exact quoted job. */
 latestStagedJob(roomId:string,jobId:string){
  const row=this.db.prepare(`WITH RECURSIVE chain(id) AS (
   SELECT id FROM team_jobs WHERE id=? AND room_id=?
   UNION SELECT j.id FROM team_jobs j JOIN chain c ON json_extract(j.value_json,'$.stagedPriorJobId')=c.id WHERE j.room_id=?
  ) SELECT j.value_json FROM chain c JOIN team_jobs j ON j.id=c.id ORDER BY j.rowid DESC LIMIT 1`).get(jobId,roomId,roomId);
  return row?JSON.parse(String(row.value_json)):undefined;
 }
 /** Project a control only beside its authenticated, locally submitted Room message. */
 stagedInputReceipts(roomId:string,messageIds:string[]){
  if(!messageIds.length)return [];
  return this.db.prepare(`SELECT b.origin_id AS messageId,b.room_id AS roomId,j.id AS jobId,
   coalesce(json_extract(o.value_json,'$.stagedControl'),CASE json_extract(o.value_json,'$.chosen')
    WHEN 'stop' THEN 'stop_requested' ELSE json_extract(o.value_json,'$.chosen') END) AS status
   FROM team_outbox b JOIN product_operations o ON o.id='message-handling:'||b.id
   JOIN team_jobs j ON j.id=json_extract(o.value_json,'$.targets[0].jobId') AND j.room_id=b.room_id
   WHERE b.room_id=? AND b.origin_id IN (SELECT value FROM json_each(?)) AND b.state='sent'
   AND json_extract(j.value_json,'$.stagedDelivery')=1 AND json_extract(o.value_json,'$.messageId')=b.origin_id
   AND json_extract(o.value_json,'$.roomId')=b.room_id AND json_extract(o.value_json,'$.status')='applied'
   AND (json_type(o.value_json,'$.stagedControl')='text' OR
    (json_extract(o.value_json,'$.chosen') IN ('stop','scope_change_held','narrowed') AND EXISTS (
     SELECT 1 FROM product_operations f WHERE f.id='staged-interrupt:'||j.id AND json_extract(f.value_json,'$.messageId')=b.origin_id)))`)
   .all(roomId,JSON.stringify(messageIds)) as {messageId:string;roomId:string;jobId:string;status:string}[];
 }
 stagedActiveJobs(rootId:string):any[]{
  return this.db.prepare(`SELECT value_json FROM team_jobs WHERE state IN ('queued','held','routing','running','waiting','stopping')
   AND (id=? OR json_extract(value_json,'$.groupResponse.sourceJobId')=? OR json_extract(value_json,'$.peer.rootJobId')=? OR json_extract(value_json,'$.masterRelay.rootJobId')=?)`)
   .all(rootId,rootId,rootId,rootId).map(row=>JSON.parse(String(row.value_json)));
 }
 waitingJobs():any[]{return this.db.prepare("SELECT value_json FROM team_jobs WHERE state='waiting' ORDER BY rowid").all().map(row=>JSON.parse(String(row.value_json)));}
 recordedJobs(roomId:string){return this.db.prepare('SELECT value_json FROM team_jobs WHERE room_id=? ORDER BY rowid DESC LIMIT 10000').all(roomId).map(r=>JSON.parse(String(r.value_json)));}
 messageIdsWithWorkRecords(roomId:string,messageIds:string[]):Set<string>{
  if(!messageIds.length)return new Set();
  const rows=this.db.prepare(`SELECT DISTINCT json_extract(result.value,'$.messageId') AS message_id
   FROM team_jobs job, json_each(job.value_json,'$.results') result
   WHERE job.room_id=?
    AND json_extract(result.value,'$.messageId') IN (SELECT value FROM json_each(?))
    AND (json_array_length(job.value_json,'$.toolTrace')>0
     OR json_array_length(job.value_json,'$.workEvidence')>0
     OR json_type(job.value_json,'$.artifactPeerReview')='object')`).all(roomId,JSON.stringify(messageIds));
  return new Set(rows.map(row=>String(row.message_id)));
 }
 /** Only local receipts can associate a message with original, appended or recovering work. */
 workForAnchors(roomId:string,messageIds:string[]){
  if(!messageIds.length)return [];
  return this.db.prepare(`WITH anchors AS (SELECT value AS message_id FROM json_each(?)),
   appended AS (
    SELECT b.origin_id AS message_id,json_extract(o.value_json,'$.jobId') AS job_id
    FROM team_outbox b JOIN product_operations o ON o.id='work-input:'||b.id
    WHERE b.room_id=? AND b.state='sent' AND b.origin_id IN anchors
     AND json_extract(o.value_json,'$.roomId')=b.room_id AND json_extract(o.value_json,'$.messageId')=b.origin_id
     AND json_extract(o.value_json,'$.mode')='append'
     AND json_extract(o.value_json,'$.status') IN ('waiting_boundary','staged','injected','completed','needs_review')
   ), origins AS (
    SELECT message_id FROM anchors UNION
    SELECT origin_id FROM team_jobs j WHERE room_id=? AND (id IN (SELECT job_id FROM appended) OR EXISTS (
     SELECT 1 FROM json_each(j.value_json,'$.results') r WHERE json_extract(r.value,'$.messageId') IN anchors))
   ), mail AS (
    SELECT json_extract(value_json,'$.jobId') AS job_id,json_extract(value_json,'$.originId') AS source,
     json_extract(value_json,'$.botId') AS bot_id,
     CASE WHEN json_extract(value_json,'$.status') IN ('pending','unknown')
      OR (json_extract(value_json,'$.status')='accepted' AND json_extract(value_json,'$.taskRef') IS NOT NULL
       AND NOT coalesce(json_extract(value_json,'$.effectSynced'),0)) THEN 1 ELSE 0 END AS unsettled
    FROM product_operations WHERE id GLOB 'mail-intent:*' AND json_extract(value_json,'$.roomId')=?
   )
   SELECT id,state,origin_id AS originId,json_extract(value_json,'$.stopResultUnknown') AS stopResultUnknown,
    coalesce(json_extract(value_json,'$.failure.code'),json_extract(value_json,'$.reason')) AS failureCode,
    (SELECT max(unsettled) FROM mail WHERE source=j.origin_id AND
      (job_id=j.id OR bot_id=coalesce(json_extract(j.value_json,'$.activeBotId'),json_extract(j.value_json,'$.failure.botId')))) AS mailUnsettled,
    json_extract(value_json,'$.needsReview') AS needsReview,json_extract(value_json,'$.recoveryOf') AS recoveryOf,
    json_extract(value_json,'$.recoveryContext.unexecutedReply.messageId') AS recoveredReceipt,
    json_extract(value_json,'$.currentHandoffId') AS handoffId,
    CASE WHEN json_extract(value_json,'$.handoffReceipt.operationId')=json_extract(value_json,'$.currentHandoffId')
     THEN (SELECT json_group_array(json_extract(m.value,'$.state'))
      FROM json_each(j.value_json,'$.handoffReceipt.members') m) END AS memberStates,
    (SELECT json_group_array(message_id) FROM appended WHERE job_id=j.id) AS inputs,
    (SELECT json_group_array(json_extract(r.value,'$.messageId')) FROM json_each(j.value_json,'$.results') r) AS receipts
   FROM team_jobs j WHERE room_id=? AND origin_id IN origins`)
   .all(JSON.stringify(messageIds),roomId,roomId,roomId,roomId).map(row=>({
    id:String(row.id),originId:String(row.originId),state:String(row.state),
    stopResultUnknown:!!row.stopResultUnknown,needsReview:!!row.needsReview,
    mailUnsettled:row.mailUnsettled===null?undefined:!!row.mailUnsettled,failureCode:String(row.failureCode??''),
    recoveryOf:row.recoveryOf?String(row.recoveryOf):undefined,handoffId:row.handoffId?String(row.handoffId):undefined,
    recoveredReceipt:row.recoveredReceipt?String(row.recoveredReceipt):undefined,
    memberStates:row.memberStates?JSON.parse(String(row.memberStates)) as string[]:[],
    inputs:JSON.parse(String(row.inputs)) as string[],receipts:JSON.parse(String(row.receipts)) as string[]
   }));
 }
 jobForMessage(roomId:string,messageId:string){const row=this.db.prepare("SELECT value_json FROM team_jobs WHERE room_id=? AND EXISTS(SELECT 1 FROM json_each(team_jobs.value_json,'$.results') WHERE json_extract(value,'$.messageId')=?) ORDER BY rowid DESC LIMIT 1").get(roomId,messageId);return row?JSON.parse(String(row.value_json)):null;}
 inboxJobs(){return this.db.prepare("SELECT id,room_id AS roomId,state,substr(json_extract(value_json,'$.reason'),1,512) AS reason FROM (SELECT * FROM team_jobs ORDER BY rowid DESC LIMIT 100) WHERE state IN ('unknown','blocked')").all();}
 /** An upgrade cannot infer the contents of an earlier reply from a truncated job page. */
 groupAnswerAlreadySent(roomId:string,originId:string,correctedJobId?:string){
  return !!this.db.prepare(`SELECT 1 FROM team_jobs WHERE room_id=? AND origin_id=? AND id!=?
   AND coalesce(json_extract(value_json,'$.trigger'),'') IN ('','group-response','group-discussion','recovery')
   AND coalesce(json_extract(value_json,'$.groupResponse.planningBlocked'),0)=0
   AND (json_extract(value_json,'$.delivery')='room' OR json_array_length(value_json,'$.results')>0
    OR (state='unknown' AND json_extract(value_json,'$.execution.phase')='delivery')) LIMIT 1`).get(roomId,originId,correctedJobId??'');
 }
 jobs(roomId?:string){return this.db.prepare('SELECT value_json FROM team_jobs '+(roomId?'WHERE room_id=? ':'')+'ORDER BY rowid DESC LIMIT 100').all(...(roomId?[roomId]:[])).map(row=>JSON.parse(String(row.value_json)));}
 /** A busy history in one status must not evict another status. Rank lightweight
  * candidates before projecting fields. Execution context and bodies stay in SQLite. */
 statusBoardJobs(roomIds?:string[]){
  const limit=100;
  // claim() cannot start successors of failed prerequisites. Propagate only
  // that fact, without exposing a parent ID, changing the queue or retrying.
  const rows=this.db.prepare(`
   WITH RECURSIVE dependencies(child,parent) AS (
    SELECT id,json_extract(value_json,'$.afterJobId') FROM team_jobs WHERE state='queued' AND json_extract(value_json,'$.afterJobId') IS NOT NULL
    UNION
    SELECT j.id,d.value FROM team_jobs j, json_each(j.value_json,'$.dependsOnJobIds') d WHERE j.state='queued'
   ), blocked_queue(id) AS (
    SELECT d.child FROM dependencies d LEFT JOIN team_jobs p ON p.id=d.parent
    WHERE p.id IS NULL OR p.state IN ('blocked','unknown','stopped','cancelled')
    UNION
    SELECT d.child FROM dependencies d JOIN blocked_queue b ON d.parent=b.id
   ), ranked AS (
    SELECT j.rowid AS seq,b.id IS NOT NULL AS prerequisiteBlocked, row_number() OVER (
     PARTITION BY CASE
      WHEN b.id IS NOT NULL THEN 'blocked'
      WHEN j.state IN ('queued','routing','running','stopping','waiting') THEN 'active'
      WHEN j.state='delivered' AND json_type(j.value_json,'$.needsReview') IS NOT 'true' THEN 'completed'
      WHEN j.state IN ('blocked','unknown','delivered') OR (j.state='stopped' AND json_type(j.value_json,'$.stopResultUnknown')='true') THEN 'blocked'
      ELSE 'inactive' END
     ORDER BY coalesce(json_extract(j.value_json,'$.finishedAt'),json_extract(j.value_json,'$.createdAt')) DESC,j.rowid DESC
    ) AS position
    FROM team_jobs j LEFT JOIN blocked_queue b ON b.id=j.id
    WHERE j.state IN ('queued','routing','running','stopping','waiting','delivered','unknown','blocked','held','stopped','cancelled','noop')
    AND j.room_id IN (SELECT room_id FROM team_settings WHERE ? OR room_id IN (SELECT value FROM json_each(?)))
    AND NOT EXISTS(SELECT 1 FROM product_state WHERE key='deleted-conversation:'||j.room_id AND value_json='true')
   )
   SELECT ranked.position,ranked.prerequisiteBlocked,j.id,j.room_id AS roomId,j.origin_id AS originId,j.state,
    json_extract(j.value_json,'$.createdAt') AS createdAt,json_extract(j.value_json,'$.finishedAt') AS finishedAt,
    json_extract(j.value_json,'$.activeBotId') AS activeBotId,json_extract(j.value_json,'$.trigger') AS trigger,
    substr(json_extract(j.value_json,'$.reason'),1,200) AS reason,
    json_type(j.value_json,'$.needsReview')='true' AS needsReview,
    json_type(j.value_json,'$.stopResultUnknown')='true' AS stopResultUnknown,
    json_extract(j.value_json,'$.peer.sourceRoomId') AS sourceRoomId,
    json_extract(j.value_json,'$.peer.sourceJobId') AS sourceJobId,
    json_extract(j.value_json,'$.peer.rootJobId') AS rootJobId,
    json_extract(j.value_json,'$.peer.fromBotId') AS fromBotId,
    json_extract(j.value_json,'$.peer.toBotId') AS toBotId,
    root.room_id AS rootRoomId,root.origin_id AS rootOriginId
   FROM ranked JOIN team_jobs j ON j.rowid=ranked.seq
   LEFT JOIN team_jobs root ON root.id=json_extract(j.value_json,'$.peer.rootJobId')
   WHERE ranked.position<=? ORDER BY coalesce(finishedAt,createdAt) DESC,seq DESC
  `).all(roomIds===undefined?1:0,JSON.stringify(roomIds??[]),limit+1);
  const jobs=rows.filter(row=>Number(row.position)<=limit).map(row=>({
   ...row,prerequisiteBlocked:row.prerequisiteBlocked===1,needsReview:row.needsReview===1,stopResultUnknown:row.stopResultUnknown===1,
  }));
  return {jobs,jobsLimited:jobs.length<rows.length};
 }
 automaticInputRooms():string[]{return this.db.prepare("SELECT DISTINCT json_extract(value_json,'$.roomId') AS roomId FROM product_operations WHERE id GLOB 'message-handling:*' AND json_extract(value_json,'$.status') IN ('pending','deciding','decided')").all().map(row=>String(row.roomId));}
 automaticInputRecords(roomId?:string):any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'message-handling:*' AND json_extract(value_json,'$.status') IN ('pending','deciding','decided','needs_review')"+(roomId?" AND json_extract(value_json,'$.roomId')=?":"")+" ORDER BY CASE WHEN json_extract(value_json,'$.status')='needs_review' THEN 1 ELSE 0 END,json_extract(value_json,'$.sequence'),rowid LIMIT 1000").all(...(roomId?[roomId]:[])).map(row=>JSON.parse(String(row.value_json)));}
 workInputRecords(roomId?:string,jobId?:string):any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'work-input:*' AND "+(roomId?"json_extract(value_json,'$.roomId')=?":"json_extract(value_json,'$.status') IN ('preparing','waiting_boundary','staged','injected')")+(jobId?" AND json_extract(value_json,'$.jobId')=?":"")+" ORDER BY json_extract(value_json,'$.createdAt') DESC LIMIT 100").all(...(roomId?[roomId]:[]),...(jobId?[jobId]:[])).map(row=>JSON.parse(String(row.value_json)));}
 workInputRecoveryPage(after=''):any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'work-input:*' AND id>? AND json_extract(value_json,'$.status') IN ('preparing','waiting_boundary','staged','injected') ORDER BY id LIMIT 100").all(after).map(row=>JSON.parse(String(row.value_json)));}
 workInputCount(roomId:string,jobId:string){return Number(this.db.prepare("SELECT count(*) AS n FROM product_operations WHERE id GLOB 'work-input:*' AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.jobId')=? AND json_extract(value_json,'$.status') IN ('preparing','waiting_boundary','staged')").get(roomId,jobId)?.n??0);}

 seenWithin(roomId:string,sequences:number[]){if(!sequences.length)return [];return this.db.prepare('SELECT sequence FROM team_seen WHERE room_id=? AND sequence IN ('+sequences.map(()=>'?').join(',')+') ORDER BY sequence').all(roomId,...sequences).map(row=>Number(row.sequence));}
 viewRevision(roomId?:string){return Number(this.db.prepare('SELECT revision FROM view_revisions WHERE scope=?').get(roomId?'room:'+roomId:'global')?.revision??0);}
 generatedFilesForJob(roomId:string,jobId:string){return projectGeneratedFiles(this.db,roomId,jobId);}
 workPage(roomId:string,before?:number,activeOnly=false){return workPage(this.db,roomId,before,activeOnly); }
 workRecordVersion(id:string){return Number(this.db.prepare('SELECT revision FROM job_view_revisions WHERE job_id=?').get(id)?.revision??0);}
 memoryBusy(roomId:string){return !!this.db.prepare("SELECT 1 FROM team_jobs WHERE room_id=? AND state IN ('routing','running','stopping','waiting') LIMIT 1").get(roomId);}
 submissionIntent(id:string){return this.db.prepare('SELECT intent_hash AS intentHash FROM team_outbox WHERE id=?').get(id)?.intentHash;}
 submission(id:string):any{return this.db.prepare('SELECT id,room_id AS roomId,state,origin_id AS originId FROM team_outbox WHERE id=?').get(id);}
 submissionEnvelope(id:string):any{const row=this.db.prepare('SELECT envelope_json FROM team_outbox WHERE id=?').get(id);return row?.envelope_json?JSON.parse(String(row.envelope_json)):undefined;}
 composerUploads(roomId:string):any[]{return this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'composer-upload:*' AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.status') NOT IN ('cancelled','attached') ORDER BY rowid DESC LIMIT 64").all(roomId).map(row=>JSON.parse(String(row.value_json)));}
 composerUploadUsage(roomId:string){return this.db.prepare("SELECT count(*) AS totalCount,count(CASE WHEN json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.sendId') IS NULL THEN 1 END) AS roomCount,coalesce(sum(json_extract(value_json,'$.file.bytes')),0) AS totalBytes FROM product_operations WHERE id GLOB 'composer-upload:*' AND json_extract(value_json,'$.status') NOT IN ('cancelled','attached')").get(roomId) as {roomCount:number;totalCount:number;totalBytes:number};}
 cancelComposerSubmission(id:string){const result=this.db.prepare("UPDATE team_outbox SET state='cancelled',envelope_json=NULL WHERE id=? AND state='pending'").run(id);if(!result.changes)throw new KTeamError('attachment_send_changed',409);}
 composerSends(roomId:string):any[]{const pending=this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'composer-send:*' AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.status') NOT IN ('complete','cancelled') ORDER BY rowid DESC LIMIT 64").all(roomId),recent=this.db.prepare("SELECT value_json FROM product_operations WHERE id GLOB 'composer-send:*' AND json_extract(value_json,'$.roomId')=? AND json_extract(value_json,'$.status') IN ('complete','cancelled') ORDER BY rowid DESC LIMIT 10").all(roomId);return [...pending,...recent].map(row=>JSON.parse(String(row.value_json)));}
 prepareSubmission(id:string,roomId:string,intentHash:string,envelope:unknown){
  const prior=this.db.prepare('SELECT intent_hash FROM team_outbox WHERE id=?').get(id);
  if(prior&&prior.intent_hash!==intentHash)throw new KTeamError('aimp_id_conflict',409);
  this.db.prepare("INSERT OR IGNORE INTO team_outbox VALUES(?,?,?,?,'pending',NULL)").run(id,roomId,intentHash,JSON.stringify(envelope));
 }
 latestSubmittedMessage(roomId:string){
  const row=this.db.prepare("SELECT origin_id FROM team_outbox WHERE room_id=? AND state='sent' ORDER BY rowid DESC LIMIT 1").get(roomId);
  return row?.origin_id as string|undefined;
 }
 pendingSubmissionFacts(){return this.db.prepare("SELECT id,room_id AS roomId,intent_hash AS intentHash,json_extract(envelope_json,'$.ts') AS timestamp FROM team_outbox WHERE state='pending' ORDER BY rowid LIMIT 100").all() as {id:string;roomId:string;intentHash:string;timestamp?:string}[];}
 pendingSubmissions(roomId?:string){return this.db.prepare("SELECT id,room_id AS roomId,intent_hash AS intentHash FROM team_outbox WHERE state='pending' "+(roomId?'AND room_id=? ':'')+'ORDER BY rowid LIMIT 100').all(...(roomId?[roomId]:[])) as {id:string;roomId:string;intentHash:string}[];}
 completeSubmission(id:string,originId:string,enqueue=true,handling?:any){
  this.db.exec('BEGIN IMMEDIATE');try{
   const row=this.db.prepare('SELECT room_id FROM team_outbox WHERE id=?').get(id);if(!row)throw new KTeamError('submission_not_found');
   if(handling){if(handling.id!=='message-handling:'+id||handling.roomId!==row.room_id||handling.messageId!==originId)throw new KTeamError('work_input_id_conflict',409);const previous=this.operation(handling.id);if(previous){if(previous.bodyHash!==handling.bodyHash||previous.messageId!==originId||previous.roomId!==handling.roomId)throw new KTeamError('work_input_id_conflict',409);}else this.saveOperation(handling,0);}
   if(enqueue&&!this.operation('work-input:'+id)){
    const jobId='job-'+originId;
    this.enqueue(jobId,String(row.room_id),originId,this.operation('codex-dispatch:'+id));
    if(handling?.chosen==='narrowed'){
     const prior=this.job(handling.targets[0].jobId),job=this.job(jobId);
     if(!prior?.stagedDelivery||prior.roomId!==job.roomId)throw new KTeamError('work_input_source_changed',409);
     job.stagedPriorJobId=prior.id;job.stagedDelivery=true;this.save(job);
    }
   }
   this.db.prepare("UPDATE team_outbox SET state='sent',origin_id=?,envelope_json=NULL WHERE id=?").run(originId,id);
   this.db.exec('COMMIT');
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 save(job:any){this.db.prepare('UPDATE team_jobs SET state=?,value_json=? WHERE id=?').run(job.state,JSON.stringify(job),job.id);}
 claim(excludedRooms:string[]=[],peerOnly=false,availability:{bots?:string[];discussions?:string[]}={}){
  if(this.workPaused())return null;
  this.db.prepare("UPDATE team_jobs SET state='blocked',value_json=json_set(value_json,'$.state','blocked','$.reason','group_dependency_failed') WHERE state='queued' AND EXISTS (SELECT 1 FROM json_each(team_jobs.value_json,'$.dependsOnJobIds') dependency JOIN team_jobs parent ON parent.id=dependency.value WHERE parent.state IN ('blocked','unknown','stopped','cancelled'))").run();
  const row=this.db.prepare("SELECT value_json FROM team_jobs WHERE state='queued' AND (json_extract(value_json,'$.afterJobId') IS NULL OR json_extract(value_json,'$.afterJobId') IN (SELECT id FROM team_jobs WHERE state IN ('delivered','noop'))) AND (room_id NOT IN (SELECT value FROM json_each(?)) OR json_extract(value_json,'$.trigger') IN ('group-response','group-discussion') OR json_extract(value_json,'$.groupPlanPending')=1) AND (?=0 OR json_extract(value_json,'$.groupPlanPending')=1 OR json_extract(value_json,'$.trigger') IN ('peer','assistant-relay','group-response','group-discussion')) AND (CASE WHEN json_extract(value_json,'$.trigger')='group-discussion' OR json_extract(value_json,'$.groupPlanPending')=1 THEN '' ELSE coalesce(json_extract(value_json,'$.groupResponse.botId'),json_extract(value_json,'$.peer.toBotId'),json_extract(value_json,'$.groupPlan.ownerId'),json_extract(value_json,'$.execution.botId'),json_extract(value_json,'$.activeBotId'),'') END) NOT IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM json_each(team_jobs.value_json,'$.dependsOnJobIds') dependency LEFT JOIN team_jobs parent ON parent.id=dependency.value WHERE parent.id IS NULL OR parent.state NOT IN ('delivered','noop')) ORDER BY CASE WHEN json_extract(value_json,'$.trigger') IN ('peer','assistant-relay','group-response','group-discussion') THEN 0 ELSE 1 END,rowid LIMIT 1").get(JSON.stringify(excludedRooms),peerOnly?1:0,JSON.stringify(availability.bots??[]));if(!row)return null;
  const job=JSON.parse(String(row.value_json));job.state='routing';job.claimedAt=new Date().toISOString();const changed=this.db.prepare("UPDATE team_jobs SET state='routing',value_json=? WHERE id=? AND state='queued'").run(JSON.stringify(job),job.id);return changed.changes===1?job:null;
 }
 reserveCall(job:any,team:TeamSettings,persistJob=true,witness?:any){
  this.recordCall(job,team,persistJob?'job':'service',witness);
 }
 // Only the host's validated voice lease or local warm-up may use this
 // admission path. Never infer it from a caller-supplied job or request ID.
 reserveVoiceCall(budget:{id:string;calls:number},team:TeamSettings,witness?:unknown){
  this.recordCall(budget,team,'voice',witness);
 }
 private recordCall(job:any,team:TeamSettings,source:'job'|'service'|'voice',witness?:any){
  const persistJob=source==='job',roomId=source==='voice'?team.roomId:job.roomId;
  const previousCalls=job.calls;
  this.db.exec('BEGIN IMMEDIATE');try{
   if(this.workPaused())throw new KTeamError('team_paused',409);
   if(source==='voice'){
    const current=this.settings(roomId);
    if(current?.paused)throw new KTeamError('team_paused',409);
    if(!current||current.revision!==team.revision||current.delivery==='external-agent'||
       current.kind!=='assistant'&&current.kind!=='direct'||this.state('deleted-conversation:'+roomId))
     throw new KTeamError('assist_changed',409);
   }
   const receiptId=witness?'request-attempt:'+witness.attemptId:undefined;const priorReceipt=receiptId?this.operation(receiptId):null;
   if(priorReceipt&&(priorReceipt.jobId!==job.id||priorReceipt.roomId!==roomId||['logicalCallId','adapter','kind','requestDigest'].some(k=>priorReceipt.witness[k]!==witness[k])))throw new KTeamError('request_witness_changed',409);
   if(priorReceipt?.counted){this.db.exec('COMMIT');return;}
   // Keep dates sortable and all existing keys intact. A distinct separator
   // prevents a room named "voice:…" from colliding with voice usage.
   const day=calendarWindow().today+(source==='voice'?'/voice:':':')+team.roomId;
   if(source!=='voice'){
    const calls=Number(this.db.prepare('SELECT calls FROM team_call_budgets WHERE day=?').get(day)?.calls??0);
    if(job.calls>=team.maxRuns||calls>=team.dailyCalls)throw new KTeamError('team_budget_exhausted',409);
   }
   this.db.prepare('INSERT INTO team_call_budgets VALUES(?,1) ON CONFLICT(day) DO UPDATE SET calls=calls+1').run(day);
   const budgetRoot=persistJob&&job.id?chargeWork(this,job,team,'call',!!receiptId):undefined;
   job.calls++;if(persistJob)this.save(job);if(receiptId){const prior=this.operation(receiptId);this.saveOperation({...prior,id:receiptId,roomId,jobId:job.id,witness,budgetRoot,counted:true,createdAt:prior?.createdAt??Date.now()},prior?.revision??0);}this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');job.calls=previousCalls;throw e;}
 }
 withModelBudgetEvidence(job:any){
  const failure=job.failure;
  if(!['model','routing'].includes(failure?.phase)||failure.httpStatus!==undefined
   ||!(failure.code==='team_budget_exhausted'||failure.code==='model_execution_failed'&&failure.causeCode==='team_budget_exhausted'))return job;
  const latest=this.db.prepare(`SELECT json_extract(value_json,'$.witness.status') AS status FROM product_operations
   WHERE id GLOB 'request-attempt:*' AND json_extract(value_json,'$.counted')=1 AND json_extract(value_json,'$.witness.phase')='responded'
    AND json_extract(value_json,'$.jobId')=? AND json_extract(value_json,'$.witness.kind') IN ('chat','routing','retry','distill')
    AND json_type(value_json,'$.witness.status')='integer' ORDER BY rowid DESC LIMIT 1`).get(job.id);
  if(latest?.status!==429)return job;
  return {...job,failure:{...failure,code:'model_http_429',httpStatus:429,causeCode:'team_budget_exhausted'}};
 }
 observeRequest(job:any,witness:any){
  if(!witness||witness.version!==1||typeof witness.attemptId!=='string'||!/^[a-z0-9-]{36}$/.test(witness.attemptId)||!['reserved','responded','unknown'].includes(witness.phase))throw new KTeamError('request_witness_invalid');
  this.transaction(()=>{const id='request-attempt:'+witness.attemptId,prior=this.operation(id);if(prior&&JSON.stringify([prior.witness.logicalCallId,prior.witness.adapter,prior.witness.kind,prior.witness.requestDigest])!==JSON.stringify([witness.logicalCallId,witness.adapter,witness.kind,witness.requestDigest]))throw new KTeamError('request_witness_changed',409);if(prior&&(prior.jobId!==job.id||prior.roomId!==job.roomId))throw new KTeamError('request_witness_changed',409);if(prior?.witness.phase==='responded'||(prior&&witness.phase==='reserved'))return;if(prior?.budgetRoot)settleWork(this,prior.budgetRoot,prior.witness.phase,witness.phase);this.saveOperation({...prior,id,roomId:job.roomId,jobId:job.id,witness,counted:prior?.counted??false,createdAt:prior?.createdAt??Date.now()},prior?.revision??0);});
 }
 markSeen(roomId:string,sequences:number[]){const statement=this.db.prepare('INSERT OR IGNORE INTO team_seen VALUES(?,?)');for(const seq of sequences)statement.run(roomId,seq);}
 seen(roomId:string):number[]{return this.db.prepare('SELECT sequence FROM team_seen WHERE room_id=? ORDER BY sequence').all(roomId).map(row=>Number(row.sequence));}
 recover(){this.db.prepare("UPDATE team_jobs SET state='unknown',value_json=json_set(value_json,'$.state','unknown','$.reason','host_restarted_result_unknown','$.recoveredAt',?) WHERE state IN ('routing','running','stopping')").run(new Date().toISOString());}
 close(){this.db.close();}
}
