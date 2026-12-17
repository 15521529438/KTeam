import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

export type PanelBounds=()=>{x:number;y:number;width:number;height:number}|undefined;
export type InputWatch={check:()=>Promise<void>;close:()=>void};

// One private pipe per utterance. The helper never sends keys, event data,
// coordinates or application names. A broken guard cannot authorize a step.
export function watchVoiceInput(helper:string,panel:PanelBounds|undefined,stop:()=>void):InputWatch{
 const child=spawn(helper,['--assist','takeover'],{stdio:['pipe','pipe','ignore']});
 const lines=createInterface({input:child.stdout});
 let closed=false,ready=false;
 let done:((ok:boolean)=>void)|undefined;
 const close=()=>{
  if(closed)return;
  closed=true;
  done?.(false);
  lines.close();
  child.stdin.end();
  if(child.exitCode===null&&child.signalCode===null)child.kill();
 };
 const lost=()=>{if(!closed){close();stop();}};
 child.once('error',lost);
 child.once('close',lost);
 child.stdout.on('error',lost);
 child.stdin.on('error',lost);
 lines.on('line',line=>{
  if(line==='ready'&&!ready)ready=true;
  else if(line==='ok'&&ready&&done)done(true);
  else lost();
 });
 return {close,async check(){
  if(closed||done)throw Error('assist_taken_over');
  const box=panel?.();
  const rect=box&&[box.x,box.y,box.width,box.height];
  const checked=await new Promise<boolean>(resolve=>{
   const timer=setTimeout(lost,1000).unref();
   done=ok=>{clearTimeout(timer);done=undefined;resolve(ok);};
   child.stdin.write(rect&&rect.every(Number.isFinite)?rect.join(' ')+'\n':'check\n');
  });
  if(!checked||closed)throw Error('assist_taken_over');
 }};
}
