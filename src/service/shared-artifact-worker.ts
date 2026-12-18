import {createCipheriv,createDecipheriv,randomBytes,randomUUID,sign} from 'node:crypto';
import {freemem} from 'node:os';
import {KTeamError} from '../errors.js';
import type {SharedCredential,SharedTrust} from './shared-devices.js';
import {isolatedCandidate} from './shared-artifact-candidate.js';
import {auditText,blockBytes,candidateSummary,normalizeText,capability,type Audit,checkAttempt,checkDigest,receiptStatement,sha256,stamp,validateBlock,validateManifest,
 type Manifest} from './shared-artifact-contract.js';
import type {TeamStore} from './team-store.js';

interface AgentIdentity{trust:SharedTrust;credential:SharedCredential;privateKey:string}
interface Staged{
 attempt:string;manifestHash:string;target:string;source:string;expiresAt:number;boot:string;
 blocks:Record<string,string>;candidate?:string;
}
type Cleanup={trust:SharedTrust;attempt:string;signature:string};
const stageKey='artifact-worker-stage:v1',cleanupKey='artifact-worker-cleanup:v1';

function seal(plain:Buffer,key:Buffer,context:string){
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
 cipher.setAAD(Buffer.from(context));
 const body=Buffer.concat([cipher.update(plain),cipher.final()]);
 return Buffer.concat([nonce,cipher.getAuthTag(),body]).toString('base64');
}
function unseal(sealed:string,key:Buffer,context:string){
 const bytes=Buffer.from(sealed,'base64');
 const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
 cipher.setAuthTag(bytes.subarray(12,28));
 cipher.setAAD(Buffer.from(context));
 return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]);
}
function same(value:unknown):asserts value{
 if(!value)throw new KTeamError('shared_artifact_workspace_changed',409);
}
function belongs(stage:Staged,identity:AgentIdentity){
 return stage.target===identity.credential.deviceId&&stage.source===identity.credential.coordinatorId;
}

/**
 * One bounded logical workspace per attempt in the host's private SQLite database.
 * No peer-supplied filesystem names. Only ciphertext is persisted, never the decryption key.
 */
export class SharedArtifactWorker{
 private readonly boot=randomUUID();
 constructor(private store:TeamStore,private now:()=>number){}
 private stage(){return this.store.state<Staged>(stageKey);}
 private queue(){return this.store.state<Cleanup[]>(cleanupKey)??[];}
 private discard(identity:AgentIdentity,stage:Staged){
  same(belongs(stage,identity));
  this.store.transaction(()=>{
   const current=this.stage();
   if(current?.manifestHash===stage.manifestHash)this.store.setState(stageKey,null);
   const signature=sign(null,receiptStatement('cleaned',stage.manifestHash),identity.privateKey).toString('base64url');
   const pending=this.queue().filter(item=>item.signature!==signature);
   this.store.setState(cleanupKey,[...pending,{trust:identity.trust,attempt:stage.attempt,signature}]);
  });
 }
 clear(identity:AgentIdentity|null){
  const staged=this.stage();
  if(!staged)return;
  if(identity&&belongs(staged,identity))this.discard(identity,staged);
  else this.store.setState(stageKey,null);
 }
 async flush(post:(trust:SharedTrust,body:string)=>Promise<any>,coordinatorId:string){
  for(const item of this.queue()){
   if(item.trust.coordinatorId!==coordinatorId)continue;
   const value=await post(item.trust,JSON.stringify({attempt:item.attempt,signature:item.signature}));
   same(value?.ok===true);
   this.store.setState(cleanupKey,this.queue().filter(entry=>entry.signature!==item.signature));
  }
 }
 private stored(manifestHash:string){
  const data=this.stage();
  same(data&&data.manifestHash===manifestHash&&data.boot===this.boot&&data.expiresAt>this.now());
  return data;
 }
 private materialize(m:Manifest,key:Buffer,manifestHash:string){
  const stage=this.stored(manifestHash);
  const bytes=Buffer.concat(m.blocks.map((_,i)=>{
   const block=unseal(stage.blocks[i]!,key,manifestHash+':'+i);
   validateBlock(m,i,block);
   return block;
  }));
  same(bytes.length===m.bytes&&sha256(bytes)===m.inputDigest);
  return bytes;
 }
 async run(identity:AgentIdentity,expectedManifestHash:string|undefined,call:(input:Record<string,unknown>)=>Promise<any>,
           purge:(trust:SharedTrust,body:string)=>Promise<any>){
  const {credential}=identity;
  const send=(action:string,extra:Record<string,unknown>={})=>call({action,schema:1,boot:this.boot,...extra});
  let key:Buffer|undefined;
  try{
   await this.flush(purge,credential.coordinatorId);
   const available=freemem()>=4*capability.maxBytes&&!this.store.workPaused();
   const probe=await send('probe',{capability,available,programDigest:sha256(auditText.toString()),pathDigest:sha256(process.execPath)});
   same(probe.schema===1&&Array.isArray(probe.cleanup));
   const unfinished=this.stage();
   let completed:{confirmed:true;attempt:string;resultDigest:string}|undefined;
   for(const receipt of probe.cleanup){
    const m:Manifest=receipt.manifest;
    validateManifest(m);
    if(unfinished?.manifestHash===stamp(m)&&receipt.resultDigest)
     completed={confirmed:true,attempt:m.attempt,resultDigest:checkDigest(receipt.resultDigest)};
    this.discard(identity,{attempt:m.attempt,target:m.target,source:m.source,manifestHash:stamp(m),boot:m.boot,
     expiresAt:m.expiresAt,blocks:{}});
   }
   const offer=probe.offer,stored=this.stage();
   if(stored&&(!belongs(stored,identity)||stored.boot!==this.boot||stored.expiresAt<=this.now()||stored.manifestHash!==offer?.manifestHash))
    this.clear(identity);
   await this.flush(purge,credential.coordinatorId);
   if(completed)return completed;
   if(!expectedManifestHash||!available)return {available,pending:!!offer,bytes:offer?.bytes,output:offer?.output,manifestHash:offer?.manifestHash};
   same(offer&&offer.manifestHash===expectedManifestHash);
   const attempt=checkAttempt(offer.attempt),manifestHash=checkDigest(offer.manifestHash);
   const ref={attempt,manifestHash};
   const claimed=await send('claim',ref);
   const m:Manifest=claimed.manifest;
   validateManifest(m);
   same(offer.output===m.output&&stamp(m)===manifestHash&&m.attempt===attempt&&m.source===credential.coordinatorId&&m.boot===this.boot&&
    m.target===credential.deviceId&&m.generation===credential.deviceGeneration&&m.coordinatorGeneration===credential.coordinatorGeneration&&
    m.expiresAt>this.now());
   key=Buffer.from(checkDigest(claimed.key),'hex');
   if(!this.stage())this.store.setState(stageKey,{...ref,target:m.target,source:m.source,boot:this.boot,expiresAt:m.expiresAt,blocks:{}} satisfies Staged);
   for(let index=0;index<m.blocks.length;index++){
    same(!this.store.workPaused());
    const local=this.stored(manifestHash).blocks[index];
    if(local){
     try{validateBlock(m,index,unseal(local,key,manifestHash+':'+index));continue;}
     catch{/* Bad local data is replaced only by an authenticated block of the same manifest. */}
    }
    const response=await send('block',{...ref,index});
    same(response.manifestHash===manifestHash&&response.index===index&&typeof response.data==='string');
    const bytes=Buffer.from(response.data,'base64');
    validateBlock(m,index,bytes);
    const stage=this.stored(manifestHash);
    stage.blocks[index]=seal(bytes,key,manifestHash+':'+index);
    this.store.setState(stageKey,stage);
   }
   this.materialize(m,key,manifestHash);
   const receipt=await send('stored',{...ref,signature:sign(null,receiptStatement('stored',manifestHash),identity.privateKey).toString('base64url')});
   same(receipt.stored===true&&!this.store.workPaused());
   // A received message is not a durable file. Re-open and hash the isolated workspace before execution.
   const data=this.materialize(m,key,manifestHash);
   const report:Audit=auditText(data);
   if(m.output){
    const context=manifestHash+':revision';
    const sealed=isolatedCandidate(this.store,seal(normalizeText(data),key,context));
    const body=unseal(sealed,key,context);
    report.candidate=candidateSummary(body);
    const {blocks}=report.candidate;
    same(Number.isSafeInteger(receipt.outputCursor)&&receipt.outputCursor>=0&&receipt.outputCursor<=blocks.length);
    for(let index=receipt.outputCursor;index<blocks.length;index++){
     same(!this.store.workPaused()&&m.expiresAt>this.now());
     const bytes=body.subarray(index*blockBytes,(index+1)*blockBytes);
     const returned=await send('output',{...ref,index,data:bytes.toString('base64')});
     same(returned.index===index&&returned.digest===blocks[index]);
    }
    body.fill(0);
   }
   const stage=this.stored(manifestHash);
   stage.candidate=seal(Buffer.from(JSON.stringify(report)),key,manifestHash+':candidate');
   this.store.setState(stageKey,stage);
   const candidate=unseal(this.stored(manifestHash).candidate!,key,manifestHash+':candidate');
   same(stamp(JSON.parse(candidate.toString()))===stamp(report));
   const signature=sign(null,receiptStatement('verified',manifestHash,report),identity.privateKey).toString('base64url');
   const result=await send('verified',{...ref,report,signature});
   same(result.confirmed===true);
   key.fill(0);
   this.clear(identity);
   await this.flush(purge,credential.coordinatorId);
   return {confirmed:true,attempt,resultDigest:stamp(report)};
  }catch(error){
   if(!(error instanceof KTeamError&&error.code==='shared_coordinator_unreachable')){
    key?.fill(0);
    this.clear(identity);
    await this.flush(purge,credential.coordinatorId).catch(()=>{});
   }
   throw error;
  }finally{key?.fill(0);}
 }
}
