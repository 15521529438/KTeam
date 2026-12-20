import {closeSync,constants,fchmodSync,fstatSync,ftruncateSync,lstatSync,openSync,readSync,writeSync} from 'node:fs';
import {join} from 'node:path';

const limit=512*1024;
export function appendVoiceMetrics(root:string,name:'voice-performance.jsonl'|'voice-vision.jsonl'|'voice-preparation.jsonl',row:Record<string,number>){
 const line=Buffer.from(JSON.stringify(row)+'\n');
 if(line.length>limit||!lstatSync(root).isDirectory())return;
 const path=join(root,name);
 const prior=lstatSync(path,{throwIfNoEntry:false});
 if(prior&&!prior.isFile())return;
 // On Windows an append-only handle cannot truncate a damaged file.
 // Keep the same checked descriptor for both rotation and the next write.
 const windows=process.platform==='win32';
 const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|(windows?0:constants.O_APPEND)|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
 try{
  const info=fstatSync(fd);
  if(!info.isFile()||info.nlink!==1||process.getuid&&info.uid!==process.getuid())return;
  if(!windows&&(info.mode&0o777)!==0o600)fchmodSync(fd,0o600);
  // Never concatenate a new record with a line torn by a previous crash.
  const last=Buffer.alloc(1);
  let end=info.size;
  if(end>0&&(end+line.length>limit||readSync(fd,last,0,1,end-1)!==1||last[0]!==10)){
   ftruncateSync(fd,0);
   end=0;
  }
  for(let offset=0;offset<line.length;){
   const n=writeSync(fd,line,offset,line.length-offset,windows?end+offset:null);
   if(!n)return;
   offset+=n;
  }
 }finally{closeSync(fd);}
}
