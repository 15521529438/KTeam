import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {MAX_REVIEW_BYTES,MAX_REVIEW_LINES} from '../protocol/artifact-review.js';
import {canonical} from '../protocol/json.js';

export const workRoute='/shared/v1/artifact-work';
export const blockBytes=32*1024;
export const sha256=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
export const stamp=(value:unknown)=>sha256(canonical(value));
export function checkDigest(value:unknown):string{
 if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))throw new KTeamError('shared_artifact_digest_invalid');
 return value;
}
export function checkAttempt(value:unknown):string{
 if(typeof value!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value))throw new KTeamError('shared_artifact_request_invalid');
 return value;
}

// A fixed, versioned executor. The protocol cannot carry executable code, a model URL or a filesystem path.
export const capability={
 schema:1, operation:'text-audit-v1', program:'KTeam', model:'none', isolation:'encrypted-attempt-v1',
 domain:'private-paired', egress:'coordinator-only', cost:0, slots:1, maxBytes:MAX_REVIEW_BYTES,
};
export interface Manifest{
 attempt:string; source:string; target:string; boot:string; generation:number; coordinatorGeneration:number;
 scope:string; inputDigest:string; bytes:number; blocks:string[]; expiresAt:number; slot:'input.txt'; mediaType:'text/plain';
}
export type Audit=ReturnType<typeof auditText>;
export function auditText(data:Buffer){
 if(data.length>MAX_REVIEW_BYTES)throw new KTeamError('shared_artifact_size',413);
 let content:string;
 try{content=new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{throw new KTeamError('shared_artifact_text_required',409);}
 const lines=content.split(/\r\n|\n|\r/);
 if(lines.length>MAX_REVIEW_LINES||content.includes('\0'))throw new KTeamError('shared_artifact_text_required',409);
 const conflicts:number[]=[], whitespace:number[]=[], controls:number[]=[], placeholders:number[]=[];
 for(const [n,line] of lines.entries()){
  if(/^(?:<{7}|>{7}|={7}|\|{7})(?:\s|$)/.test(line))conflicts.push(n+1);
  if(/[ \t]$/.test(line))whitespace.push(n+1);
  if(/[\u202a-\u202e\u2066-\u2069]/.test(line))controls.push(n+1);
  if(/\b(?:TODO|FIXME|TBD)\b|待填写|待补充/.test(line))placeholders.push(n+1);
 }
 return {lines:lines.length,conflicts,whitespace,controls,placeholders};
}
export function validateManifest(m:Manifest){
 if(!m||m.slot!=='input.txt'||m.mediaType!=='text/plain'||!Number.isSafeInteger(m.bytes)||m.bytes<0||
    m.bytes>MAX_REVIEW_BYTES||!Array.isArray(m.blocks)||m.blocks.length!==Math.ceil(m.bytes/blockBytes)||
    !Number.isSafeInteger(m.expiresAt))throw new KTeamError('shared_artifact_manifest_invalid',409);
 checkAttempt(m.attempt);checkDigest(m.scope);checkDigest(m.inputDigest);
 m.blocks.forEach(checkDigest);
}
export function validateBlock(m:Manifest,index:number,block:Buffer){
 if(!Number.isSafeInteger(index)||index<0||index>=m.blocks.length||
    block.length!==Math.min(blockBytes,m.bytes-index*blockBytes)||sha256(block)!==m.blocks[index])
  throw new KTeamError('shared_artifact_block_invalid',409);
}
export function receiptStatement(kind:'stored'|'verified'|'cleaned',manifestHash:string,output?:Audit){
 return Buffer.from(canonical(['kteam-artifact-receipt-v1',kind,manifestHash,output??null]));
}
