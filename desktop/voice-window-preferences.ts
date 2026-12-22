import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';

const record=z.strictObject({scope:z.string().regex(/^[0-9a-f]{64}$/),quickNavigation:z.boolean(),brief:z.boolean(),realtime:z.boolean()});
type Choice=Omit<z.infer<typeof record>,'scope'>;
export function windowScope(target:{roomId:string;botId:string},route:{provider:string;model:string;asr:string;realtime?:string;sampled?:true}){
 return createHash('sha256').update(JSON.stringify([target.roomId,target.botId,route.provider,route.model,
  route.asr,route.realtime,!!route.sampled])).digest('hex');
}

// Never retain the computer-audio test switch, a window identity or its contents.
// A different destination cannot inherit a prior choice to stream frames.
export class VoiceWindowPreferences{
 private file:string;
 constructor(root:string){this.file=join(root,'voice-window-options.json');}
 private read(){
  try{
   if(statSync(this.file).size<=32768)return z.array(record).max(128).parse(JSON.parse(readFileSync(this.file,'utf8')));
  }catch{/* First use and invalid data both default to opt-out. */}
  return [];
 }
 get(scope:string):Choice|undefined{
  const item=this.read().find(v=>v.scope===scope);
  if(item)return {quickNavigation:item.quickNavigation,brief:item.brief,realtime:item.realtime};
 }
 set(scope:string,options:Choice){
  const rows=this.read().filter(v=>v.scope!==scope).slice(-127);
  rows.push(record.parse({scope,...options}));
  const tmp=this.file+'.'+randomUUID();
  try{
   writeFileSync(tmp,JSON.stringify(rows),{flag:'wx',mode:0o600});
   renameSync(tmp,this.file);
  }finally{rmSync(tmp,{force:true});}
 }
}
