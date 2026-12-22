import {pinyin} from 'pinyin-pro';
import {dangerousVoiceControl} from '../protocol/voice-control.js';
import {spokenApplication} from './spoken-application.js';
import {narrationOnly} from './spoken-navigation.js';

const han=/^\p{Script=Han}{2,24}$/u;
const instructions=/打开|切到|切回|启动|切换|调出|点击|按下|输入|复制|粘贴|再把|然后|顺便|同时|或者|并且|取消|别|不|勿|停|撤销|算了|说错/u;
const ordinal=/^(?:第([一二两三四五六七八九十]|[1-9]\d?)(?:个字?|字|位)?|首字|头一个字|末字|尾字|最后(?:一)?(?:个字?|字|位))$/u;
const sound=(s:string)=>pinyin(s,{toneType:'none',type:'array'});

function parts(speech:string){
 if(!speech||speech.length>160)return;
 // A final transcript may join several clips with LF or CRLF. Treat
 // them as boundaries, never splice the end of one command into another.
 const lines=speech.normalize('NFKC').replace(/([,。.!;]?) *\r?\n/gu,(_,mark:string)=>mark||'。');
 if(/[\p{C}\p{Zl}\p{Zp}]/u.test(lines))return;
 const compact=lines.replace(/\s+/gu,'').replace(/[。.!]+$/u,'');
 // A negated character followed by an explicit replacement is not a
 // prohibition. Leave all other negation intact for the stop checks.
 const clauses=compact.replace(/(^|[,。.!;])不是(\p{Script=Han}),?是(?=\p{Script=Han}{2,6}的\p{Script=Han}(?:[,。.!;]|$))/gu,'$1$2是')
  .split(/[,。.!;]/u);
 if(!clauses.every(Boolean)||clauses.length>4)return;
 return clauses;
}

function explanation(raw:string){
 const clause=raw.replace(/^(?:其实是?|(?:我)?(?:说的|指的)是)/u,'');
 if(clause.startsWith('是')||narrationOnly(clause)||dangerousVoiceControl.test(clause)||instructions.test(clause))return;
 const parsed=/^(?:(.{1,24}?)是)?(\p{Script=Han}{2,6})的(\p{Script=Han})$/u.exec(clause);
 if(!parsed)return;
 const [,anchor,word,glyph]=parsed;
 if(anchor&&!ordinal.test(anchor)&&!/^\p{Script=Han}+$/u.test(anchor))return;
 const letters=Array.from(word!),sounds=sound(word!);
 // If ASR also mistyped the isolated character, require a single
 // homophone inside the example word. Never substitute from a dictionary.
 const heard=sound(glyph!)[0];
 const positions=letters.map((_,i)=>i).filter(i=>letters.includes(glyph!)?letters[i]===glyph:sounds[i]===heard);
 if(positions.length!==1)return;
 const i=positions[0]!;
 return {anchor,letter:letters[i]!,syllable:sounds[i]!};
}

// This predicate may suppress an irrelevant visual lookup. It cannot
// authorize an action or supply the missing application name.
export function isApplicationSpelling(speech:string){
 const clauses=parts(speech);
 if(!clauses||!clauses.slice(1).every(s=>!!explanation(s)))return false;
 const first=clauses[0]!;
 if(explanation(first))return true;
 const command=spokenApplication(first);
 if(!command)return false;
 if(clauses.length>1)return true;
 // Even a joined phrase with an unclear name boundary must not be
 // passed to the application resolver as one long name. Require an
 // actual example word rather than matching every possessive phrase.
 if(!/\p{Script=Han}{2,6}的\p{Script=Han}$/u.test(first))return false;
 const chars=Array.from(command.name);
 return chars.some((_,i)=>i>=2&&!!explanation(chars.slice(i).join('')));
}

function indexFor(anchor:string|undefined,name:string,syllables:string[],syllable:string){
 const chars=Array.from(name);
 const location=anchor&&ordinal.exec(anchor);
 if(location){
  const digit=location[1];
  if(!digit)return /^(?:首|头)/u.test(anchor!)?0:chars.length-1;
  return (Number(digit)||'〇一二三四五六七八九十'.indexOf(digit.replace('两','二')))-1;
 }
 if(anchor){
  const hint=sound(anchor);
  if(hint.length===1){
   if(hint[0]!==syllable)return;
  }else{
   // The repeated name may have been misheard too. Its initials are a
   // consistency check only. The correction itself must be homophonic.
   if(hint.length!==chars.length)return;
   const initials=(text:string)=>pinyin(text,{pattern:'initial',type:'array'});
   const expected=initials(name);
   if(initials(anchor).some((v,i)=>!v||v!==expected[i]))return;
  }
 }
 const hits=syllables.map((_,i)=>i).filter(i=>syllables[i]===syllable);
 if(hits.length===1)return hits[0];
}

function apply(name:string,explanations:string[],opener=false){
 if(!explanations.length||!han.test(name)||instructions.test(name)||spokenApplication('打开'+name)?.name!==name)return;
 const syllables=sound(name),chars=Array.from(name);
 let result:string|undefined;
 for(const raw of explanations){
  const hint=explanation(raw);
  if(!hint)return;
  const index=indexFor(hint.anchor,name,syllables,hint.syllable);
  if(index===undefined||syllables[index]!==hint.syllable)return;
  const amended=chars.slice();
  amended[index]=hint.letter;
  const next=amended.join('');
  if(!opener&&next===name||result&&result!==next)return;
  result=next;
 }
 if(!result||instructions.test(result)||spokenApplication('打开'+result)?.name!==result||
    sound(result).some((v,i)=>v!==syllables[i]))return;
 return {name:result,explicit:true,corrected:true as const};
}

// The prior name is supplied by the owner of a pending, undispatched
// application request, never extracted from previous chat or screen text.
export function repairApplication(speech:string,prior?:string){
 const clauses=parts(speech);
 if(!clauses)return;
 const [first,...rest]=clauses;
 const command=spokenApplication(first!);
 if(!command)return prior?apply(prior,clauses):undefined;
 if(!/\p{Script=Han}{2,6}的\p{Script=Han}$/u.test(first!))return apply(command.name,rest,true);
 // With no punctuation keep the entire explanation marker, if present.
 // A silent boundary is usable only when there is one possible split.
 const marked=/(?:其实|是)\p{Script=Han}{2,6}的\p{Script=Han}$/u.test(first!);
 let found:ReturnType<typeof apply>;
 for(let i=1;i<first!.length;i++){
  const suffix=first!.slice(i);
  if(marked?!/^(?:其实|.{1,24}是)\p{Script=Han}{2,6}的\p{Script=Han}$/u.test(suffix):
    !/^\p{Script=Han}{2,6}的\p{Script=Han}$/u.test(suffix))continue;
  const app=spokenApplication(first!.slice(0,i));
  const candidate=app&&apply(app.name,[suffix,...rest],true);
  if(!candidate)continue;
  if(found)return;
  found=candidate;
 }
 return found;
}
