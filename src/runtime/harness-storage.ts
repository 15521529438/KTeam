import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,realpathSync,lstatSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {KTeamError} from '../errors.js';
import type {HarnessSessionScope} from './harness-session.js';
const reviews=new Map<string,Set<string>>();
export function harnessLocation(scope:Pick<HarnessSessionScope,'root'|'botId'|'roomId'|'bindingRevision'|'fingerprint'|'routine'>,cwd:string){
 // Room conversations and routine runs never share one model session. The routine
 // part is appended only when present so existing session identities stay stable.
 const parts:unknown[]=[scope.botId,scope.roomId,scope.bindingRevision,scope.fingerprint,cwd];
 if(scope.routine)parts.push(scope.routine.threadId);
 const identity=createHash('sha256').update(JSON.stringify(parts)).digest('hex');return {identity,directory:join(scope.root,'harness',identity)};}
export function harnessMemoryDirectory(scope:Parameters<typeof harnessLocation>[0],cwd:string,managed?:boolean){
 const current=harnessLocation(scope,cwd).directory;
 if(!managed)return current;
 const legacy=harnessLocation(scope,realpathSync(homedir())).directory;
 // Adopt only the private memory of the exact same Bot, Room and binding.
 const files=['memory.sqlite','memory'].filter(name=>existsSync(join(legacy,name)));
 for(const name of files){
  const path=join(legacy,name),entry=lstatSync(path);
  if(realpathSync(path)!==path||entry.isSymbolicLink()||(name==='memory.sqlite'?(!entry.isFile()||entry.nlink!==1):!entry.isDirectory()))throw new KTeamError('memory_review_storage_invalid',403);
 }
 return files.length?legacy:current;
}
/** The original runtime and memory reviewer share an OS-backed lock; a crash releases it. */
export function acquireHarnessStorage(directory:string){mkdirSync(directory,{recursive:true,mode:0o700});if(realpathSync(directory)!==directory||lstatSync(directory).isSymbolicLink())throw new KTeamError('harness_storage_invalid');const path=join(directory,'access-lock.sqlite');if(existsSync(path)){const stat=lstatSync(path);if(!stat.isFile()||stat.nlink!==1)throw new KTeamError('harness_storage_invalid');}const db=new DatabaseSync(path);try{db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');}catch{db.close();throw new KTeamError('harness_session_busy',409);}let closed=false;return ()=>{if(!closed){closed=true;db.exec('ROLLBACK');db.close();}};}
export function beginMemoryReview(root:string,roomId:string){const rooms=reviews.get(root)??new Set<string>();if(rooms.has(roomId))throw new KTeamError('memory_review_busy',409);rooms.add(roomId);reviews.set(root,rooms);return ()=>{rooms.delete(roomId);if(!rooms.size)reviews.delete(root);};}
export const memoryReviewRooms=(root:string)=>[...(reviews.get(root)??[])];
