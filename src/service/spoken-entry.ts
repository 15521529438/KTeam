import {dangerousVoiceControl,type VoiceControl} from '../protocol/voice-control.js';
import {spokenControlNoun,visualOperationRequested} from './spoken-navigation.js';

export type SpokenEntry={field:string;plan:{action:'setText';id:number;text:string}|{action:'focus';id:number}};
export type EntryRequest=SpokenEntry|'ambiguous'|'unavailable';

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
  if(!['AXTextArea','AXTextField','AXSearchField'].includes(c.role))return false;
  const label=c.label.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
  const searchField=c.role==='AXSearchField'||/搜索|查找|\bsearch\b/iu.test(label);
  if(search&&!searchField)return false;
  if(generic)return search===searchField;
  return label===name||label===target;
 });
 if(fields.length>1)return 'ambiguous';
 const field=fields[0];
 if(!field||!field.actions.includes('focus')||dangerousVoiceControl.test(field.label.normalize('NFKC')))return 'unavailable';
 return {field:field.label,plan:{action:'focus',id:field.id}};
}

// A literal field name and a single, short value can be checked without a
// model inventing a field ID or rewriting the value. No fuzzy matches for
// writes. The selected window still needs a fresh check and a user decision.
export function spokenEntry(speech:string,controls:VoiceControl[]):SpokenEntry|'ambiguous'|undefined{
 if(speech.length>200)return;
 // The preposition can be transcribed as its homophone. Only resolve it
 // before an explicit field type and location, never inside the name or value.
 speech=speech.replace(/^(请|麻烦)再(?=[\p{L}\p{N} _-]{1,61}(?:文本框|输入框|编辑框|字段)(?:里|中)(?:填写|填入|输入|写入|键入))/u,'$1在');
 if(!visualOperationRequested(speech)||dangerousVoiceControl.test(speech)||
    /[\p{C}？?，,、；;！!]|然后|接着|再把|再点|顺便|同时|并且|或者|可能|据说|说要|先把/u.test(speech))return;
 const phrase=speech.trim().replace(/[。.]$/u,'').replace(/^(?:请|麻烦)?(?:你)?(?:帮我)?/u,'');
 const match=/^在(.{1,64}?)(?:里|中)(?:填写|填入|输入|写入|键入)(.{1,96})$/u.exec(phrase)??
  /^(?:把|将)(.{1,64}?)(?:(?:里|中)?的(?:内容|文字|值))?(?:改为|改成)(.{1,96})$/u.exec(phrase);
 if(!match)return;
 const name=match[1]!.trim(),text=match[2]!.trim();
 if(!/^[\p{L}\p{N} _-]{1,64}$/u.test(name)||!/^[\p{L}\p{N} _-]{1,96}$/u.test(text))return;
 const candidates=controls.filter(c=>c.label&&(c.label===name||['文本框','输入框','编辑框','字段'].some(s=>c.label+s===name)));
 if(candidates.length>1)return 'ambiguous';
 const field=candidates[0];
 if(!field||!['AXTextField','AXTextArea','AXSearchField'].includes(field.role)||
    !field.actions.includes('setText')||dangerousVoiceControl.test(field.label)||/^(?:文本框|输入框|编辑框|字段)$/u.test(field.label))return;
 return {field:field.label,plan:{action:'setText',id:field.id,text}};
}
