import {dangerousVoiceControl,entryLabel,type VoiceControl} from '../protocol/voice-control.js';
import {narrationOnly,spokenControlNoun,visualOperationRequested} from './spoken-navigation.js';

export type SpokenEntry={field:string;plan:{action:'setText';id:number;text:string}|{action:'focus';id:number}};
export type EntryRequest=SpokenEntry|'ambiguous'|'unavailable';
const textField=(c:VoiceControl)=>['AXTextArea','AXTextField','AXSearchField'].includes(c.role);
const searchField=(c:VoiceControl)=>c.role==='AXSearchField'||/搜\s*索|查\s*找|\b(?:search|find)\b/iu.test(c.label.normalize('NFKC'));

// Clicking an input means placing the caret, not filling the field or
// pressing a nearby button. Never infer a target from existing field text.
export function spokenFieldFocus(speech:string,controls:VoiceControl[]):EntryRequest|undefined{
 const phrase=spokenControlNoun(speech);
 if(!phrase)return;
 const target=phrase.target.replace(/(?:里面|里|中)$/u,'')
  .replace(/^(?:这个|那个|当前的?)?(?:最?(?:底部|下方|下边|下面|底下))的?/u,'').replace(/^(?:这个|那个|当前的?)/u,'');
 const match=/^(.*?)(输入框|输入栏|输入区|文本框|编辑框|搜索框|输入按钮|输入按键)$/u.exec(target);
 if(!match)return;
 const name=match[1]!.replace(/的$/u,'');
 const search=match[2]==='搜索框';
 const generic=!name||/^(?:文字|文本)$/u.test(name);
 if(!generic&&/^输入按/u.test(match[2]!))return;
 // At the inventory limit only the desktop can attest to uniqueness in
 // the full accessibility tree. Never infer focus from setText.
 if(dangerousVoiceControl.test(target)||new Set(controls.map(c=>c.id)).size!==controls.length)return 'unavailable';
 const fields=controls.filter(c=>{
  if(!textField(c))return false;
  const label=c.label.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
  if(generic)return search===searchField(c);
  if(search&&!searchField(c))return false;
  return label===name||label===target;
 });
 if(fields.length>1)return 'ambiguous';
 const field=fields[0];
 if(!field||!field.actions.includes('focus')||dangerousVoiceControl.test(field.label.normalize('NFKC')))return 'unavailable';
 return {field:field.label,plan:{action:'focus',id:field.id}};
}

export function sensitiveEntry(value:string){
 const normalized=value.normalize('NFKC');
 return [normalized,normalized.replace(/\s+/gu,'')].some(text=>dangerousVoiceControl.test(text)||
  /口令|令牌|证件号|身份证|校验码|动态码|私钥|秘钥|\b(?:otp|pin|token|secret|passcode|passphrase|api[ _-]?key)\b/iu.test(text));
}

const compound=/然后|接着|再把|顺便|同时|并且|或者|可能|据说|说要|先把|取消|说错|改口|暂缓|再(?:写|输|填|点|按|去)|(?:并|,|别|勿)(?:按|点|输入|填写|写|改成|改为|发|选)/u;
const anotherAction=/发给|发出|转发|回车|按下|点击|点一下|切换|打开|打印|粘贴|复制|滚动|勾选|展开|收起/u;
const notLiteral=/^(?:法|框|区|栏|了|过|的|完|后|时|按钮|错误|失败|成功|一段(?:话|文字)|这段|刚才|上面|下面|这个|那个|别|勿)|^(?:吧|一下|文字|内容)$|(?:再|以及|但是|并|还是|改为|改成|[，,、：:])$/u;
const otherField=/输入框|搜索框|输入栏|输入区|文本框|编辑框|字段|(?:到|进|在|至).{1,20}(?:里面|里|中|内)$/u;
const genericEditor=/^(?:(?:当前|这个|该)(?:窗口|页面|界面|屏幕)?的?)?(最?(?:底部|下方|下边|下面|底下)的?)?(?:文字|文本)?(?:输入框|输入栏|输入区|文本框|编辑框)$/u;
const shortLine=/^一?(?:行(?:文字|字|话)|句(?:话|祝福语|问候语|问候|祝福|短句))(.*)$/u;

// Only the user's final utterance can supply a literal. An explicit request
// to compose a sentence can identify an editor, never supply its contents.
function parseEntry(speech:string){
 if(speech.length>200||/[\p{C}\p{Zl}\p{Zp}]/u.test(speech)||sensitiveEntry(speech))return;
 // The preposition can be transcribed as its homophone. Only resolve it
 // before an explicit field type and location, never inside the name or value.
 const command=speech.trim().replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我|给我)?(?:直接)?/u,'').trim();
 const located=command.replace(/^再(?=[\p{L}\p{N} _-]{0,61}(?:输入框|输入栏|输入区|文本框|编辑框|字段)(?:里面|里|中|内)[，,\s]*(?:随便)?(?:填写|填入|输入|写|键入))/u,'在');
 if(located!==command)speech=located;
 // The recognizer can insert a pause between the field name and verb.
 // Keep every separator inside the dictated value for compound checks.
 const compact=speech.normalize('NFKC').replace(/\s+/gu,'')
  .replace(/^(在|[^,]{1,12}在)([\p{L}\p{N}_-]{0,64}?(?:输入框|输入栏|输入区|文本框|编辑框|字段)(?:里面|里|中|内)?),(?=输入|填写|写)/u,'$1$2');
 if(compound.test(compact)||anotherAction.test(compact))return;
 const phrase=located.replace(/[。.]$/u,'').trim();
 const into=/^(?:把|将)(.+?)(?:写到|写进|填到|输入到)(.{1,64}?)(?:里面|里|中)?$/u.exec(phrase);
 if(into?narrationOnly(speech):!visualOperationRequested(speech))return;
 const writing=/^在([\p{L}\p{N} _-]{0,61}?(?:输入框|输入栏|输入区|文本框|编辑框|字段))(?:里面|里|中|内)?[，,\s]*(随便)?(?:写上|写入|写|输入|填写|填入|键入)(.+)$/u.exec(phrase);
 const named=/^在(.{1,64}?)(?:里面|里|中|内|(?<=输入框|输入栏|输入区|文本框|编辑框|字段))[，,\s]*(?:填写|填入|输入|写入|键入)(.+)$/u.exec(phrase)??
  /^(?:把|将)(.{1,64}?)(?:(?:里|中)?的(?:内容|文字|值))?(?:改为|改成)(.+)$/u.exec(phrase);
 if((writing||named)&&into)return;
 const name=(writing?.[1]??named?.[1]??into?.[2]??'').trim();
 let raw=writing?.[3]??named?.[2]??into?.[1]??/^(?:输入|写入|键入)(.+)$/u.exec(phrase)?.[1];
 if(!raw||((named||into)&&!name)||!/^[\p{L}\p{N} _-]{0,64}$/u.test(name))return;
 const rest=shortLine.exec(raw.trim())?.[1]?.trim();
 if(!into&&(rest===''||rest==='吧')){
  if(writing&&genericEditor.test(name))return {name,text:undefined};
  return;
 }
 if(writing){
  if(writing[2]||/^(?:着|有|的是|上去|一篇|一段|一封|一些|随便|任意|随意)/u.test(raw.trim()))return;
  if(rest!==undefined){
   if(!/^(?:[，,：:]|内容[是为])/u.test(rest))return;
   raw=rest.replace(/^[，,：:]\s*/u,'').replace(/^内容[是为][，,：:\s]*/u,'');
   if(!raw)return;
  }else if(/^一?(?:行(?:字|文字|话)|句)/u.test(raw.trim()))return;
 }
 const text=raw.trim().replace(/^[，,：:]\s*/u,'').replace(/^(?:“(.+)”|「(.+)」|"(.+)")$/u,'$1$2$3').trim();
 if(text.length>96||!/^[\p{L}\p{N}][\p{L}\p{N} _.,，、：:/+-]*[。！!]?$/u.test(text))return;
 const content=text.normalize('NFKC').replace(/\s+/gu,'');
 if(notLiteral.test(content)||otherField.test(content)||/改(?:成|为|一下)|不对|说错了|等一下|算了|重新(?:写|输|填)/u.test(content))return;
 return {name,text};
}

export function genericEntryTarget(speech:string):'bottom'|'focused'|undefined{
 const entry=parseEntry(speech);
 if(!entry)return;
 if(!entry.name)return 'focused';
 const match=genericEditor.exec(entry.name);
 if(match)return match[1]?'bottom':'focused';
}

export function spokenComposition(speech:string,controls:VoiceControl[]):{id:number}|'unavailable'|'ambiguous'|undefined{
 const entry=parseEntry(speech);
 if(!entry||entry.text!==undefined)return;
 if(new Set(controls.map(c=>c.id)).size!==controls.length)return 'unavailable';
 const candidates=controls.filter(c=>textField(c)&&!searchField(c));
 if(candidates.length>1)return 'ambiguous';
 const field=candidates[0];
 if(!field||!field.actions.includes('setText')||sensitiveEntry(field.label))return 'unavailable';
 return {id:field.id};
}

// A bare dictation can only address a unique non-search editor. Count all
// matching fields before checking actions. Never infer a name from its value.
export function spokenEntry(speech:string,controls:VoiceControl[]):EntryRequest|undefined{
 const entry=parseEntry(speech);
 if(!entry||entry.text===undefined)return;
 const {name,text}=entry;
 const generic=!name||genericEditor.test(name);
 if(new Set(controls.map(c=>c.id)).size!==controls.length)return 'unavailable';
 const candidates=controls.filter(c=>textField(c)&&(generic?!searchField(c):
  c.label&&(c.label===name||['文本框','输入框','编辑框','字段'].some(s=>c.label+s===name))));
 if(candidates.length>1)return 'ambiguous';
 const field=candidates[0];
 if(!field||!field.actions.includes('setText'))return generic?'unavailable':undefined;
 // The complete name and value must fit the verifiedControlResult receipt.
 if(sensitiveEntry(field.label)||entryLabel(field.label,text).length>195)return 'unavailable';
 return {field:field.label,plan:{action:'setText',id:field.id,text}};
}
