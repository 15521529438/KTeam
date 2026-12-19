import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {KTeamError} from '../errors.js';
import {createManagedFile} from '../runtime/managed-file-creation.js';
import {captureGeneratedFile} from '../runtime/generated-files.js';
import {recordGeneratedFile} from '../runtime/generated-file-receipts.js';
import {spaceSettings} from './kteam-space.js';
import {managedCreationCurrent} from './managed-file-creation.js';
import type {TeamStore} from './team-store.js';
import {sha256,stamp} from './shared-artifact-contract.js';

function directory(path:string){
 const stat=lstatSync(path,{bigint:true});
 if(!stat.isDirectory()||realpathSync(path)!==path)throw new KTeamError('shared_artifact_workspace_changed',409);
 return {root:path,dev:String(stat.dev),ino:String(stat.ino)};
}

// The child pins its cwd before opening anything. Only ciphertext crosses stdin. No user
// filenames, command arguments, working tree, environment variables or keys are inherited.
const isolatedFile=String.raw`
const fs=require('node:fs');
const [dev,ino]=process.argv.slice(1);
const root=fs.statSync('.',{bigint:true});
if(String(root.dev)!==dev||String(root.ino)!==ino)process.exit(2);
const privateDir=fs.mkdtempSync('.kteam-revision-');
const fresh=fs.lstatSync(privateDir,{bigint:true});
if(!fresh.isDirectory())process.exit(2);
process.chdir(privateDir);
const actual=fs.statSync('.',{bigint:true});
if(fresh.dev!==actual.dev||fresh.ino!==actual.ino)process.exit(2);
const path='candidate.sealed';
try{
 const out=fs.openSync(path,'wx',0o600);
 try{fs.writeFileSync(out,fs.readFileSync(0));fs.fsyncSync(out);}finally{fs.closeSync(out);}
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const file=fs.fstatSync(fd);
  if(!file.isFile()||file.nlink!==1||file.size>200000)throw Error();
  process.stdout.write(fs.readFileSync(fd));
 }finally{fs.closeSync(fd);}
}finally{
 fs.unlinkSync(path);
 process.chdir('..');
 const current=fs.lstatSync(privateDir,{bigint:true});
 if(current.dev===actual.dev&&current.ino===actual.ino)fs.rmdirSync(privateDir);
}
`;
export function isolatedCandidate(store:TeamStore,ciphertext:string){
 const {root,dev,ino}=directory(realpathSync(store.root));
 const result=spawnSync(process.execPath,['-e',isolatedFile,dev,ino],{cwd:root,input:ciphertext,timeout:10_000,
  env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},maxBuffer:200_000,windowsHide:true});
 if(result.status!==0||result.stdout.toString()!==ciphertext)throw new KTeamError('shared_artifact_workspace_changed',409);
 return result.stdout.toString();
}

function destination(store:TeamStore){
 const space=spaceSettings(store);
 if(!space.available)throw new KTeamError('space_unavailable',409);
 return {...directory(space.path),revision:space.revision};
}
export const destinationDigest=(store:TeamStore)=>stamp(destination(store));

/** Only the owner can ratify the specific returned bytes. The immutable output lives
 * in the owner's Space, never the source directory or a caller-selected destination. */
export function publishCandidate(store:TeamStore,source:{roomId:string;toolCallId:string},scope:string,
                                  attempt:string,expectedDestination:string,bytes:Buffer){
 const original=store.generatedFilesForTool(source.roomId,source.toolCallId)[0];
 const job=store.job(original.facts.jobId);
 const dir=destination(store);
 if(stamp(dir)!==expectedDestination)throw new KTeamError('shared_artifact_workspace_changed',409);
 const revisions=join(dir.root,'Revisions');
 try{directory(revisions);}catch(error){
  if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
 }
 const sha=sha256(bytes),key='artifact-revision-publish:'+scope;
 const nonce=randomUUID();
 const intent=store.stateOnce(key,{attempt,sha,nonce});
 if(intent.attempt!==attempt||intent.sha!==sha)throw new KTeamError('shared_artifact_revision_conflict',409);
 const name='revision-'+intent.nonce+'.txt';
 const target={...dir,path:join(dir.root,'Revisions',name)};
 // A lost response can only inspect this exact destination. Never repeat an unknown write.
 if(intent.nonce===nonce)createManagedFile(target,bytes.toString('utf8'));
 if(!managedCreationCurrent(target))throw new KTeamError('shared_artifact_workspace_changed',409);
 let file:ReturnType<typeof captureGeneratedFile>;
 try{file=captureGeneratedFile(target.path,store.root,source.roomId);}
 catch{throw new KTeamError('shared_artifact_publication_unknown',409);}
 if(file.sha256!==sha||file.bytes!==bytes.length)throw new KTeamError('shared_artifact_publication_unknown',409);
 const toolCallId='revision-'+attempt;
 return {result:{toolCallId,name,roomId:source.roomId,sha256:sha},
  record:()=>recordGeneratedFile(store,job,{name:'write',id:toolCallId,state:'completed',botId:original.botId,file,finishedAt:new Date().toISOString()})};
}
