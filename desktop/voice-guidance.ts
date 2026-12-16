import {asksToSend,manualSendHint} from '../src/protocol/manual-send.js';
import {controlPlan} from '../src/protocol/voice-control.js';
import {describeAction,localGuideTarget,type VoiceAction,type VoiceSurface} from './voice-controls.js';

export type Guide={kind:'point'|'answer';text:string;x?:number;y?:number;w?:number;h?:number};

function concise(text:string){
 const line=text.replace(/\s+/gu,' ').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,'').trim();
 if(line.length<=160)return line;
 return line.slice(0,159).replace(/[\uD800-\uDBFF]$/u,'')+'…';
}

export function actionGuide(surface:VoiceSurface,action:VoiceAction):Guide|undefined{
 const plan=controlPlan.safeParse(action).data;
 if(!plan||plan.action==='answer')return;
 const box=localGuideTarget(surface,{id:plan.id});
 if(!box)return;
 try{
  // Use the same target and uniqueness checks as the actual operation.
  // Never repeat text that is about to be inserted into a field.
  const {label}=describeAction(surface,plan);
  const text=plan.action==='setText'?'填写文本框':label;
  return {kind:'point',text:concise(text),...box};
 }catch{return;}
}

function quotedPhrase(text:string){
 const matches=new Set<string>();
 for(const match of text.matchAll(/「([^「」]+)」|『([^『』]+)』|“([^“”]+)”|‘([^‘’]+)’|"([^"]+)"|'([^']+)'|\x60([^\x60]+)\x60/gu)){
  const phrase=match[0].slice(1,-1).trim();
  if(phrase)matches.add(phrase);
 }
 if(matches.size===1)return matches.values().next().value;
}

export function answerGuide(surface:VoiceSurface,question:string,answer:string):Guide|undefined{
 if(asksToSend(question)){
  const box=localGuideTarget(surface,{send:true});
  return box?{kind:'point',text:'',...box}:{kind:'answer',text:manualSendHint};
 }
 const text=concise(answer);
 if(!text)return;
 const phrase=quotedPhrase(text);
 const box=phrase&&localGuideTarget(surface,{phrase});
 return box?{kind:'answer',text,...box}:{kind:'answer',text};
}
