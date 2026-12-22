import type {VoicePacket} from '../../../src/protocol/assist-voice.js';
import {controlStepLimit,dangerousVoiceControl,type PartialControlResult} from '../../../src/protocol/voice-control.js';
import type {AssistText} from '../../../src/protocol/screen-assist.js';
import {encodeMonoWav,PauseDetector,type SpeechBoundary,type SpeechEndpoint} from './voice-audio.js';

export type VoiceBarState={
 phase:'listening'|'checking'|'speaking'|'drafting'|'acting'|'preview'|'ready'|'interrupted'|'unanswered';
 text:string;answer?:AssistText;sequence?:number;control?:boolean;issue?:PartialControlResult['issue'];verifiedSteps?:number;
};
type Input={action:'audio';packet:VoicePacket;tentative?:true}|{action:'draft';sequence:number;question:string}|
 {action:'interrupt'|'accept'|'hold';sequence:number};
type Transcript={text?:string};
type Options={
 signal:AbortSignal;streaming:boolean;control?:boolean;
 onSpeechStart?():void;onSpeechQuiet?():void;onSpeechEnd?(silentMs:number,kind?:SpeechEndpoint):void;
 onTranscript?:(segment:number,text:string,final:boolean)=>void;
 request:(input:Input)=>Promise<Transcript&{id?:string;answer?:AssistText;partial?:PartialControlResult;ok?:boolean}>;
 update:(state:VoiceBarState)=>void;fail:(error:unknown)=>void;
};
type Draft={sequence?:number;answer?:AssistText};
type Turn={
 segment:number;frames:Int16Array[];count:number;ended:boolean;id?:string;next:number;sending:boolean;
 boundary?:SpeechBoundary;boundaryFrame?:number;quietStableFrom?:number;grewAt?:number;resumedAt?:number;tailRevised?:boolean;quietTail?:boolean;
 text:string;continuing?:boolean;stable:number;previewClosed:boolean;final:boolean;draft?:Draft;
};

// ASR commonly adds a sentence stop in its final packet. Question marks,
// negations, numeric punctuation and other edits must invalidate a preview.
function comparable(text:string){
 return text.replace(/(\p{L})[。.]$/u,'$1');
}
// Endpoints affect only the wait for silence. No label or action inferred
// here is used to plan or authorize a step.
const missingTarget=/^(?:现在)?(?:请|麻烦|劳驾)?你?(?:帮我|替我|给我)?(?:直接)?(?:打开|启动|调出|切换到|切到|切回|点击|单击|点按|选择)(?:一下)?[。.!！]?$/u;
const single=/^(?:请|麻烦)?(?:帮我)?(?:点击|单击|点按|选[择中]|切(?:换)?[到回至]|回到|恢复|打开|展开|折叠|收起|显示|隐藏)[\p{L}\p{N}]{0,20}(?:按钮|标签页|选项卡|选项|菜单|窗口|视图|工具栏|边栏|导航栏|面板|页面|目录)$/u;
const command=/^(?:点击|单击|点按|点|选择|选中|切(?:换)?[到回至]|回到|打开|展开|折叠|收起|显示|隐藏)[\p{L}\p{N}]{2,20}$/u;
const postfix=/^(?:请|麻烦)?(?:帮我)?把([\p{L}\p{N}]{0,18}(?:菜单|窗口|工具栏|边栏|导航栏|面板|目录)|它)(?:重新)?(展开|收起|折叠|显示|隐藏|打开)(?:来)?$/u;
const disclosure=/^(?:请|麻烦)?(?:帮我)?(?:展开|折叠|收起|显示|隐藏|打开[\p{L}\p{N}]{0,18}(?:栏|面板|菜单|目录)$)/u;
const navigationHint=(hint?:SpeechBoundary)=>hint==='navigation'||hint==='disclosure'||hint==='sequence';
// ASR can move a comma inside the count suffix while appending the
// final verb. Ignore that punctuation only for detecting text growth.
const progressText=(text:string)=>text.replace(/(个(?:动作|操作))[，,](?=按顺序)/u,'$1');
const stepCount=(n:string)=>n==='两'?2:Number(n)||'一二三四五六'.indexOf(n)+1;
function inversePair(first:string,last:string){
 const initial=/^(展开|收起|折叠|显示|隐藏|打开)([\p{L}\p{N}]{2,20})$/u.exec(first);
 if(!initial||!/^(?:然后|接着|再|最后)/u.test(last))return false;
 const rest=last.replace(/^(?:然后|接着|最后)?(?:再)?/u,'');
 const after=postfix.exec(rest);
 const direct=/^(展开|收起|折叠|显示|隐藏|打开)([\p{L}\p{N}]{1,20})$/u.exec(rest);
 const name=after?.[1]??direct?.[2],action=after?.[2]??direct?.[1];
 if(!action||name!=='它'&&name!==initial[2])return false;
 const verbs:Record<string,string[]>={展开:['收起','折叠'],打开:['收起','折叠'],收起:['展开','打开'],折叠:['展开','打开'],显示:['隐藏'],隐藏:['显示']};
 return verbs[initial[1]!]!.includes(action);
}
function closedSequence(stem:string,total?:number){
 // An unfinished enumeration can sound like a complete command. Require
 // an explicit final clause or an exact count, never just a pause after "再".
 const words=stem.replace(/^(?:请|麻烦)?(?:帮我)?(?:在[左右上下][侧边方])?(?:按顺序|依次|首先|先)?/u,'');
 const steps=words.split(/\s*[，,、。]\s*/u);
 // Streaming snapshots often omit the comma until the final. Two verbs
 // with an explicit connector must still name the same reversible target.
 if(steps.length===1&&(total===undefined||total===2)){
  const at=words.search(/然后|接着|最后|再/u);
  return at>0&&inversePair(words.slice(0,at),words.slice(at));
 }
 if(steps.length<2||steps.length>=controlStepLimit||!command.test(steps[0]!))return false;
 // A spoken action count closes the list only when every verb and the
 // number of clauses agree. The suffix never authorizes execution.
 if(total!==undefined){
  return total===steps.length&&steps.every((part,i)=>{
   const action=part.replace(/^(?:然后|接着|最后)?(?:再)?/u,'');
   if(action.includes('它'))return i===1&&inversePair(steps[0]!,part);
   return (command.test(action)||postfix.test(action))&&!/(?:再|然后|接着|切换到|点击|选择|[的到至个])$/u.test(action);
  });
 }
 const last=steps.pop()!;
 if(steps.length===1&&inversePair(steps[0]!,last))return true;
 const counted=/^([\p{L}\p{N}]{2,20})这([二两三四五六2-6])个(?:按钮|标签页|选项卡|选项)$/u.exec(last);
 if(counted){
  const count=stepCount(counted[2]!);
  return count===steps.length+1&&steps.every(step=>/^[\p{L}\p{N}]{2,24}$/u.test(step));
 }
 return last.startsWith('最后')&&command.test(last.slice(2))&&!/(?:再|然后|接着|切换到|点击|选择|[的到至个])$/u.test(last)&&
  steps.slice(1).every(step=>command.test(step.replace(/^(?:然后|接着|再)/u,''))||/^[\p{L}\p{N}]{2,20}$/u.test(step));
}
function boundary(text:string,stable:boolean,grew:boolean,paused:boolean):SpeechBoundary|undefined{
 if(!text)return;
 // Drop spacing at a script boundary only. A split Latin word may be
 // the beginning of a longer name and must not qualify as a closed one.
 const complete=text.replace(/[。.!！?？]+$/u,'').trim()
  .replace(/(?<=\p{Script=Han})\s+(?=[a-z])|(?<=[a-z])\s+(?=\p{Script=Han})/giu,'');
 const count=/(?<![一二两三四五六七八九十百0-9])[，,、。]?这?([二两三四五六2-6])个(?:动作|操作)[，,]?按顺序执行$/u.exec(complete);
 const stem=count?complete.slice(0,count.index):complete;
 const open=/[，,、；;：:…“”「」"（()）。.！？!?]|\b(?:and|or|with|to)$/iu.test(stem)||
    /(?:先|依次|顺序|然后|接着|以及|并且|再把|不过|但是|不对|改口|说错|等一下|等等|\b(?:first|then)\b)|(?:再|并|和|或|改成|改为|还有|之后|接下来)$/iu.test(stem);
 const navigation=stable&&!/[?？]/u.test(text)&&!dangerousVoiceControl.test(stem)&&
    !/(?:并|和|与|及|或|也|之后|不要|不许|不是|别|取消|如果|之前|时候|输入|写入|填写)/u.test(stem);
 if(open||count)return navigation&&grew&&closedSequence(stem,count?stepCount(count[1]!):undefined)?'sequence':'open';
 if(!stable||paused&&!grew)return;
 // A single snapshot repeated on every packet cannot prove freshness.
 // Keep the original wait unless speech progressed to a closed command.
 const tail=postfix.exec(stem);
 const named=/^(?:请|麻烦)?(?:帮我)?(?:展开|折叠|收起|显示|隐藏)[a-z]{3,24}$/iu.test(stem);
 if(navigation&&!/(?:再|最后|然后|接着)/u.test(stem)&&(single.test(stem)||named||tail&&tail[1]!=='它')){
  if(!grew)return 'sentence';
  return tail||disclosure.test(stem)?'disclosure':'navigation';
 }
 if(!paused&&/[。.!！?？]$/u.test(text)&&/[\p{L}\p{N}]/u.test(stem))return 'sentence';
}
// ASR often emits the object of a command only after getting the last
// audio packet. It can prepare a read-only transcription from a recent
// navigation prefix. Never use this predicate to end speech or plan.
function prepareRecognition(turn:Turn,quiet:number){
 if(quiet<100||quiet>360||turn.tailRevised||turn.count>400||turn.count-quiet/20<30||
    turn.count-(turn.boundaryFrame??0)>=5||turn.grewAt!==undefined&&turn.grewAt<turn.count-quiet/20-25)return false;
 const text=turn.text;
 if(turn.grewAt!==undefined&&navigationHint(boundary(text,true,true,turn.resumedAt!==undefined)))return true;
 // Never seal on a verb alone. A quiet or foreign-language object
 // can still be arriving after the last loud syllable of the verb.
 if(quiet<160||turn.grewAt===undefined||dangerousVoiceControl.test(text)||/吗|么|呢|不|别|或者|取消|填写|输入|然后$|接着$/u.test(text))return false;
 if(/^(?:请|麻烦)?(?:帮我)?(?:点击|单击|点按|选择|展开|收起|隐藏|显示|折叠)(?!展开$|收起$|隐藏$|显示$|折叠$)[\p{L}]{1,3}$/u.test(text))return true;
 // A second, opposite verb can arrive before the ASR repeats the
 // object. Verify that the object so far matches the first one.
 const pair=/^(?:请|麻烦)?(?:帮我)?(?:先)?(显示|隐藏|展开|收起)([\p{L}\p{N}]{2,20})[，,]?(?:然后|再|接着)(显示|隐藏|展开|收起)([\p{L}\p{N}]{1,20})$/u.exec(text);
 return !!pair&&pair[2]!.startsWith(pair[4]!)&&
  inversePair(pair[1]!+pair[2]!,`然后${pair[3]}${pair[2]}`);
}
function clear(frames:Int16Array[]){
 for(const frame of frames)frame.fill(0);
 frames.length=0;
}
function encode(frames:Int16Array[],wave:boolean){
 const samples=new Int16Array(frames.length*320);
 frames.forEach((frame,index)=>samples.set(frame,index*320));
 clear(frames);
 const floats=wave?Float32Array.from(samples,x=>x/32768):undefined;
 const bytes=new Uint8Array(floats?encodeMonoWav(floats):samples.buffer);
 floats?.fill(0);
 let binary='';
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
 samples.fill(0);bytes.fill(0);
 return btoa(binary);
}

/** Audio keeps flowing while a provisional draft is in flight. Each lane has
 * its own handoff so a slow model can never hold up the next microphone frame. */
export function voiceBarTurns({signal,streaming,control=false,request,update,fail,onSpeechStart,onSpeechQuiet,onSpeechEnd,onTranscript}:Options){
 // Preserve the 100 ms preview cadence while speaking. Use shorter packets
 // only during the decision window. The 200 ms catch-up cap still applies.
 const packetFrames=control?10:5;
 let detector=new PauseDetector(650),current:Turn|undefined,running=!signal.aborted;
 // When the microphone picks up a possible correction, freeze future
 // dispatch first. The final ASR result decides which turn survives.
 let held:{turn:Turn;onset:PauseDetector;settled:Promise<void>;release:()=>void}|undefined;
 const lead:Int16Array[]=[];
 let audioGate=Promise.resolve(),modelGate=Promise.resolve(),sequence=0,segment=0;
 function stop(){
  running=false;clear(lead);
  held?.release();held=undefined;
  if(current)clear(current.frames);
  current=undefined;
 }
 function failed(error:unknown){
  if(!running)return;
  stop();fail(error);
 }
 signal.addEventListener('abort',stop,{once:true});
 if(running)update({phase:'listening',text:''});

 function discardDraft(turn:Turn){
  const number=turn.draft?.sequence;
  turn.draft=undefined;
  if(number!==undefined)modelGate=request({action:'interrupt',sequence:number}).then(()=>{}).catch(failed);
 }
 function hold(turn:Turn,number:number){
  let release!:()=>void;
  const settled=new Promise<void>(resolve=>{release=resolve;});
  held={turn,onset:detector,settled,release};
  const paused=request({action:'hold',sequence:number}).then(reply=>{
   if(reply.ok!==true)throw Error('assist_stale');
  });
  audioGate=Promise.all([audioGate,paused]).then(()=>{}).catch(failed);
 }
 function retireHeld(){
  if(!held)return;
  const old=held;held=undefined;
  discardDraft(old.turn);old.release();
 }
 function discard(){
  retireHeld();
  const old=current;
  if(!old)return;
  current=undefined;
  clear(old.frames);discardDraft(old);
  // A delayed start still owns a socket. Cancel it before opening its successor,
  // without waiting for any in-flight audio or final transcript to return.
  if(streaming||old.id)audioGate=audioGate.then(async()=>{
   if(running&&old.id)await request({action:'audio',packet:{action:'cancel',id:old.id}});
  }).catch(failed);
 }
 function interrupt(){
  if(!running)return;
  clear(lead);detector=new PauseDetector(650);
  discard();update({phase:'interrupted',text:''});
 }

 function publish(turn:Turn){
  const {answer,sequence:number}=turn.draft??{};
  if(!answer||number===undefined)return;
  if(!turn.final){update({phase:'preview',text:turn.text,answer});return;}
  // Only the final transcript can make an answer context for the next turn.
  turn.draft=undefined;
  modelGate=request({action:'accept',sequence:number}).then(()=>{
   if(current!==turn)return;
   current=undefined;update({phase:'ready',text:turn.text,answer,...(control?{control:true}:{})});
  }).catch(failed);
 }
 async function draft(turn:Turn){
  const job:Draft={};
  turn.draft=job;
  if(!control)update({phase:'drafting',text:turn.text});
  await modelGate;
  if(current!==turn||turn.draft!==job)return;
  try{
   job.sequence=++sequence;
   if(control)update({phase:'acting',sequence:job.sequence,text:turn.text});
   const result=await request({action:'draft',sequence,question:turn.text});
   if(held?.turn===turn)await held.settled;
   if(current!==turn||turn.draft!==job)return;
   if(result.partial){
    const {issue,verifiedSteps}=result.partial;
    if(!control||!turn.final||result.ok!==true||result.answer||
       !Number.isSafeInteger(verifiedSteps)||verifiedSteps<1||verifiedSteps>=controlStepLimit||
       (issue!=='protocol'&&issue!=='provider'&&issue!=='capture'))throw Error('assist_model');
    current=undefined;
    update({phase:'unanswered',text:turn.text,issue,verifiedSteps});
    return;
   }
   if(!result.answer)throw Error('assist_model');
   job.answer=result.answer;
   publish(turn);
  }catch(error){
   if(held?.turn===turn)await held.settled;
   if(current!==turn||turn.draft!==job)return;
   const code=error instanceof Error?error.message:String(error);
   if(control&&turn.final&&(code==='assist_control_protocol'||code==='assist_control_provider')){
    // The desktop has already retired this turn. Keep the next sequence fresh,
    // without accepting failed context or repeating any dispatched action.
    current=undefined;
    update({phase:'unanswered',text:turn.text,issue:code==='assist_control_protocol'?'protocol':'provider'});
    return;
   }
   failed(error);
  }
 }
 function transcript(turn:Turn,result:Transcript,final:boolean,sentThrough=turn.count){
  if(current!==turn)return;
  const text=result.text?.trim()??'';
  if(text.length>2000)throw Error('voice_transcript_too_long');
  // Display partial text independently. Only a final, nonempty recognition
  // can authorize this segment's control request.
  if(text&&(final||turn.text!==text)){
   onTranscript?.(turn.segment,text,final);
   turn.continuing=!final&&(control&&missingTarget.test(text.replace(/ +/gu,''))||
    /(?:[，,、：:…]|(?:然后|接着|以及|并且|还有|但是|因为|我想|帮我看一下|先把|改成|改为|比如|我说的是|\b(?:and|then|because))[。.!！]?)$/iu.test(text));
  }
  if(control&&!final){
   // Acknowledgements carry snapshots. Measure their age at the end of
   // the dispatched packet, never at the time a delayed reply arrives.
   const lastVoice=turn.count-detector.silentMs/20;
   const recent=!!text&&turn.count-sentThrough<5;
   // A sentence stop or exclamation appended to a growing label is
   // neither a word nor a correction. Keep the exact text for the host.
   const spoken=(s:string)=>s.replace(/(\p{L})[。.!！]$/u,'$1');
   const changed=spoken(text)!==spoken(turn.text);
   if(!recent){
    if(sentThrough>lastVoice&&turn.text)turn.tailRevised=true;
    turn.grewAt=undefined;
   }
   else if(changed){
    const previous=progressText(turn.text),next=progressText(text);
    // A recognizer may repunctuate the same words after a breath. Only
    // an explicit continuation of that exact clause counts as growth.
    const clause=comparable(previous);
    const old=turn.resumedAt!==undefined&&clause!==previous&&next.startsWith(clause)&&
     /^[，,、。]?(?:然后|接着|再|最后)/u.test(next.slice(clause.length))?clause:previous;
    if(sentThrough>lastVoice&&!next.startsWith(old))turn.tailRevised=true;
    if(sentThrough<=(turn.resumedAt??0)||old.length<2||!next.startsWith(old))turn.grewAt=undefined;
    else if(/[\p{L}\p{N}]/u.test(next.slice(old.length)))turn.grewAt=sentThrough;
   }
   if(!recent||sentThrough<=lastVoice)turn.quietStableFrom=undefined;
   else if(changed||turn.quietStableFrom===undefined)turn.quietStableFrom=sentThrough;
   const unchanged=sentThrough-(turn.quietStableFrom??sentThrough);
   const stable=unchanged>=10;
   const grew=turn.grewAt!==undefined&&turn.grewAt>=lastVoice-25;
   // A growing command already stable during speech can use the quiet tail
   // for its final check. A new word in the tail still needs an identical
   // later snapshot. A withdrawal or stalled reply keeps the full wait.
   const freshWord=grew&&!turn.tailRevised&&turn.grewAt!==undefined&&
    (turn.grewAt<=lastVoice?unchanged>=4:turn.grewAt===turn.quietStableFrom&&unchanged>=2);
   const hint=boundary(text,stable||freshWord,grew,turn.resumedAt!==undefined);
   // A one-word stop may never produce an incremental transcript. It can
   // shorten only a held turn, where dispatch is already suspended.
   turn.boundary=held&&stable&&!turn.resumedAt&&/^(?:请)?(?:先)?(?:停|停止|暂停|停下|别动|取消)(?:一下)?[。.!！]?$/u.test(text)?
    'halt':hint==='sentence'&&!stable?undefined:hint;
   turn.boundaryFrame=sentThrough;
  }
  if(held&&final){
   if(!text){
    // The main process released the same paused turn on confirmed silence.
    // Reconnect its in-flight promise. Do not issue another draft or approval.
    const old=held;held=undefined;current=old.turn;
    detector=old.onset.afterSilence(detector);
    clear(lead);clear(turn.frames);old.release();
    update({phase:'acting',sequence:current.draft!.sequence,text:current.text});
    return;
   }
   retireHeld();
  }
  if(!text){
   if(final){discard();update({phase:'listening',text:''});}
   return;
  }
  if(comparable(turn.text)!==comparable(text)){
   discardDraft(turn);
   turn.text=text;turn.stable=0;
   if(!final)update({phase:held?'checking':'speaking',text});
  }else{turn.text=text;turn.stable++;}
  if(final){
   turn.final=true;
   if(turn.draft)publish(turn);
   else void draft(turn);
  }else if(!control&&!turn.ended&&!turn.previewClosed&&turn.stable>=3&&text.replace(/[^\p{L}\p{N}]/gu,'').length>=4){
   // Screen actions can only start from final speech. Text-only drafts can preview once.
   turn.previewClosed=true;void draft(turn);
  }
 }
 function audioError(turn:Turn,error:unknown){
  if(current!==turn)return;
  if(!held&&error instanceof Error&&error.message==='voice_no_speech'){
   if(!turn.ended)detector=new PauseDetector(650);
   transcript(turn,{},true);
  }
  else failed(error);
 }
 function endSpeech(turn:Turn,kind:SpeechEndpoint){
  const quiet=detector.silentMs;
  turn.ended=true;
  detector=control?detector.next():new PauseDetector(650);
  onSpeechEnd?.(quiet,kind);
 }
 async function drain(turn:Turn){
  const id=turn.id;
  if(turn.sending||!id)return;
  turn.sending=true;
  try{
   while(current===turn){
    const quiet=control?detector.silentMs:0;
    // Poll once per 20 ms frame only around a potential early endpoint.
    // Preserve all samples and the one-in-flight limit on a slow stream.
    const minimum=quiet>=180&&quiet<=300?1:quiet>=40&&quiet<=600?2:5;
    if(!turn.ended&&turn.frames.length<minimum)break;
    const final=turn.ended&&turn.frames.length<=packetFrames;
    // Overlap server recognition only. The actual endpoint, all PCM,
    // approval and the single finish packet still follow the detector.
    if(control&&!held&&!turn.ended&&turn.quietTail===undefined&&
       turn.frames.length<=packetFrames&&prepareRecognition(turn,quiet)){
     turn.quietTail=true;
    }
    const pcm=encode(turn.frames.splice(0,packetFrames),false);
    const sentThrough=turn.count-turn.frames.length;
    const result=await request({action:'audio',packet:{
     action:final?'finish':'audio',id,sequence:turn.next++,pcm,...(turn.quietTail?{quietTail:true as const}:{})
    }});
    if(final)turn.id=undefined;
    transcript(turn,result,final,sentThrough);
    if(final)return;
    // The endpoint may have passed while this packet was in flight. Only
    // unsent PCM from the same uninterrupted silence can be the final
    // packet. A delayed reply, a revision or a resumed voice keeps listening.
    const hint=turn.boundary,queued=turn.frames.length;
    if(control&&current===turn&&!turn.ended&&!turn.tailRevised&&
       navigationHint(hint)&&turn.boundaryFrame===sentThrough&&
       queued>0&&queued<5&&detector.silentMs>queued*20){
     const kind=detector.endpoint(true,hint);
     if(kind)endSpeech(turn,kind);
    }
   }
  }catch(error){audioError(turn,error);}
  finally{turn.sending=false;}
 }
 function startStream(turn:Turn){
  audioGate=audioGate.then(async()=>{
   if(current!==turn)return;
   const {id}=await request({action:'audio',packet:{action:'start'},...(held?{tentative:true}:{})});
   if(!id)throw Error('voice_stream_closed');
   turn.id=id;
   if(current===turn)void drain(turn);
  }).catch(error=>{if(current===turn)failed(error);});
 }
 async function submitWave(turn:Turn){
  await audioGate;
  if(current!==turn)return;
  try{
   const id=turn.id=crypto.randomUUID();
   const audioBase64=encode(turn.frames,true);
   const result=await request({action:'audio',packet:{action:'transcribe',id,audioBase64},...(held?{tentative:true}:{})});
   turn.id=undefined;
   transcript(turn,result,true);
  }catch(error){audioError(turn,error);}
 }
 function receive(pcm:Int16Array){
  if(!running){pcm.fill(0);return;}
  if(pcm.length!==320){pcm.fill(0);failed(Error('voice_audio_invalid'));return;}
  // A replacement recording revokes the old control turn, including while
  // its final ASR packet is pending. Demand speech before discarding it.
  const replacing=control&&!!current?.ended;
  // A delayed partial may describe an earlier clause. Keep listening
  // when acknowledgements stop or the unsent queue covers a full packet.
  let hint=current?.ended?undefined:current?.boundary;
  if(navigationHint(hint)&&current?.sending)hint=undefined;
  if(hint&&hint!=='open'&&current&&(current.frames.length>=5||
     current.count-(current.boundaryFrame??0)>=(hint==='sentence'?15:8)))hint=undefined;
  // Keep a breath after a trailing connector in the same recording. Do
  // not delay a stop, a correction, or a complete navigation command.
  if(!held&&current?.continuing&&!current.ended&&!navigationHint(hint)&&hint!=='halt')
   hint='continuation';
  const priorQuiet=detector.silentMs;
  const started=detector.started,ended=detector.push(pcm,replacing,control,hint);
  if(!detector.started){
   lead.push(pcm);
   // Retain initial consonants while waiting for a voiced syllable. Trim
   // promptly if the old answer arrives before this becomes a correction.
   while(lead.length>(replacing?25:12))lead.shift()!.fill(0);
   return;
  }
  if(!started){
   const number=current?.draft?.sequence;
   if(replacing&&current&&number!==undefined)hold(current,number);
   else discard();
   const frames=lead.splice(0);
   current={segment:++segment,frames,count:frames.length,ended:false,next:0,sending:false,text:'',stable:0,previewClosed:false,final:false};
   if(streaming)startStream(current);
   update({phase:held?'checking':'speaking',text:''});
  }
  const turn=current;
  if(!turn){pcm.fill(0);return;}
  turn.frames.push(pcm);
  if(++turn.count>1500){failed(Error('voice_audio_too_long'));return;}
  const silentMs=detector.silentMs,kind=detector.endpointKind;
  if(control&&priorQuiet&&silentMs===0){
   if(turn.quietTail)turn.quietTail=false;
   if(priorQuiet>=160){turn.resumedAt=turn.count;turn.grewAt=undefined;}
   turn.boundary=undefined;turn.quietStableFrom=undefined;turn.tailRevised=undefined;
  }
  try{
   if(!started)onSpeechStart?.();
   // PCM advances in exact 20 ms increments. Only a new stretch of
   // silence can cross the prefetch threshold again.
   if(control&&silentMs===80)onSpeechQuiet?.();
   if(ended)endSpeech(turn,kind);
  }catch(error){failed(error);return;}
  if(current!==turn)return;
  if(streaming)void drain(turn);
  else if(ended)void submitWave(turn);
 }
 return {receive,interrupt};
}
