import {randomUUID} from 'node:crypto';
import {KTeamError} from '../src/errors.js';

export type PointAssistTarget={roomId:string;botId:string;name:string};
export function pointMemberName(name:string){return name.replace(/ · KTeam .+$/,'');}
export function sameTarget(left:PointAssistTarget,right:PointAssistTarget){
 return left.roomId===right.roomId&&left.botId===right.botId&&left.name===right.name;
}

// The panel owns a separate ScreenAssist controller. Its opaque window/session
// identifiers cannot be resolved by the main window's controller or vice versa.
export function panelRequest(target:PointAssistTarget,input:unknown){
 if(!input||typeof input!=='object'||Array.isArray(input))throw new KTeamError('assist_invalid');
 const record=input as Record<string,unknown>;
 if(record.action==='list'||record.action==='start'){
  if(record.roomId!==target.roomId||record.botId!==target.botId)throw new KTeamError('assist_changed');
 }else if(!['cancelStart','heartbeat','stop','extend','ocr','mask','transcribe','liveStart','liveAsk','liveFrame','ask','followup','interrupt'].includes(record.action as string)){
  throw new KTeamError('assist_invalid');
 }
 return input;
}

// Only return the fields used to disclose where the recording would go.
export function panelVoice(config:any){
 const voice=config?.settings?.voice,profile=voice?.defaultProfileId?voice.profiles?.[voice.defaultProfileId]:voice;
 if(voice?.asrEnabled===true&&typeof config?.revision==='string'&&typeof profile?.model==='string'&&typeof profile.baseUrl==='string'){
  try{
   const url=new URL(profile.baseUrl);
   if(['http:','https:','ws:','wss:'].includes(url.protocol)&&url.host){
    return {revision:config.revision,settings:{voice:{asrEnabled:true,baseUrl:url.origin,model:profile.model}}};
   }
  }catch{/* The panel must still allow typing. */}
 }
 return {settings:{voice:{asrEnabled:false}}};
}

export class MainMicrophone{
 private current?:string;
 get active(){return !!this.current;}
 acquire(panelOpen:boolean){
  if(panelOpen||this.active)return;
  return this.current=randomUUID();
 }
 release(token:unknown){if(token===this.current)this.clear();}
 clear(){this.current=undefined;}
}

export type AssistSettingsPage='computer'|'voice'|'models';
export function assistSettingsPage(value:unknown):AssistSettingsPage|undefined{
 return value==='computer'||value==='voice'||value==='models'?value:undefined;
}

type RoomChoice={kind?:string;roomId:string;botId?:string;delivery?:string};
type BotChoice={id:string;name:string;binding?:{kind?:string}|null;archivedAt?:number;isAssistant?:boolean};
// Only existing private conversations are eligible. The host checks membership,
// model, permissions and the window again on every new selection.
export function voiceAssistChoices(rooms:RoomChoice[],bots:BotChoice[]):PointAssistTarget[]{
 const available=new Map(bots.filter(b=>b.binding?.kind==='xiaok-hosted'&&!b.archivedAt&&b.name?.trim()).map(b=>[b.id,b]));
 const choices=new Map<string,PointAssistTarget>();
 for(const room of rooms){
  if((room.kind!=='assistant'&&room.kind!=='direct')||!room.roomId||!room.botId||room.delivery==='external-agent')continue;
  const bot=available.get(room.botId);
  if(!bot||choices.has(bot.id)&&room.kind!=='assistant')continue;
  choices.set(bot.id,{roomId:room.roomId,botId:bot.id,name:pointMemberName(bot.name)});
 }
 return [...choices.values()].sort((a,b)=>Number(!!available.get(b.botId)?.isAssistant)-Number(!!available.get(a.botId)?.isAssistant));
}
