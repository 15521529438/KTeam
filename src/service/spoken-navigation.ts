import {pinyin} from 'pinyin-pro';
import {controlStepLimit,dangerousVoiceControl,type VoiceControl,type ControlPlan} from '../protocol/voice-control.js';

type Target={label:string;role:string;panelLauncher?:true;spelled?:true;checkbox?:string};
export type Navigation={targets:Target[];notice?:string;missing?:true};
const blocked=(notice:string):Navigation=>({targets:[],notice});
const unclear=()=>blocked('没有找到唯一匹配的控件。请说出窗口上的完整名称。');
const direction=/^(?:左|右|上|下)(?:侧|边|方)(?:上方|下方)?(?:的)?/u;
const change=/^(?:点击|点按|单击|点一下|点|切换至|切换到|切换回|切回到|切到|切回|换到|换回|回到|恢复到|恢复|选中|选择)/u;
const expand=/^(展开|收起|折叠|显示|隐藏|打开)(.+)$/u;
const inverse:Record<string,string>={收起:'展开',展开:'收起',显示:'隐藏',隐藏:'显示'};
const question=/[?？]|吗|什么|怎么|呢|如何|是否|如果|假如|能否|可否|哪个|哪些|哪里|在哪|怎样|能不能|可不可以|会不会|请问|教我|解释|告诉我|举例|复述|引用|这句话|的意思/u;
const negative=/不要|不用|不必|不准|不能|不得|不许|不需要|不对|禁止|停止|暂停|保持(?:原样|不动|现状|现在这样)|先停|算了|(?:^|[,。!;])(?:请)?(?:先)?(?:勿|别|取消|等一下|等等|停|不是|说错|改口|不$)/u;
const stop=/^(?:[嗯唔啊呃额哦噢]{1,4}[,。!]?)?(?:请)?(?:先)?(?:停下来|停下|停住|暂停|停止|停|取消|等一下|等等|等会儿?|别动|别操作|别再操作|算了|不用了|不对)(?:一下|操作|执行|吧)?(?=$|[,。!]|不要|别)/u;
const end=/[。.!！]+$/u;
const keep=/^(?:(?:改一下|改口|不对)[,。!])?(?:请)?(?:先)?保持(?:原样|不动|现状|(?:现在|目前)?这样)(?=$|[,。!])/u;
// A prohibition alone may introduce a correction or a question. Require a
// second, complete instruction to leave the current view unchanged. Neither
// a named control nor a fragment of a longer utterance is evidence of a stop.
function leaveUnchanged(text:string){
 const parts=text.split(/[,。!;]/u);
 if(parts.length!==2||/然后|接着|同时|改为|而是|帮我|告诉|读取|说明|解释|转述|引用|请问|再去|但是|并且|的话/u.test(text))return false;
 const [first,second]=parts;
 return /^(?:请)?(?:先)?(?:不要|不用|不必|不许|勿|别|禁止)(?:再|继续)?(?:点击|点按|单击|选择|切换|按下|操作|执行|打开|关闭|输入|填写|滚动|移动)[\p{L}\p{N}]{0,30}$/u.test(first!)&&
  /^(?:请)?(?:继续)?保持(?:原样|现状|不动|(?:现在|目前)这样|(?:当前|现在|原来)的?(?:状态|页面|界面|窗口|视图)(?:不变)?)$/u.test(second!);
}
const noFurtherAction=/^(?:请)?(?:不要|不用|不必|勿|别)(?:再|继续|再继续)?(?:操作|执行)(?:了)?$/u;
// Fold only ASCII case for matching. Receipts and refreshed controls still
// have to carry the exact label originally observed in the window.
const clean=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'').replace(/[A-Z]/gu,c=>c.toLowerCase());
export function narrationOnly(speech:string){
 const text=clean(speech);
 return question.test(text)||stop.test(text)||negative.test(text)||
  /^["'「“【<]|(?:例如|比如|原话|示例|假设|写着|提到|转述|描述|读出|念出|说的是|意思是|这句|刚才|刚刚|已经|试想|就会|会不会|的话|以后|之后会|的时候|好像|是不是|对不对)/u.test(text);
}

// The verb 按 can also introduce a criterion (按日期排序). Callers must require
// a complete control noun. Only strip references to the current surface.
const currentSurface=/^(?:你)?(?:这个|当前(?:这个)?|现在的|该)?(?:界面|页面|窗口|屏幕)(?:[里中上]的?|的|(?=最?(?:底部|下方|下边|下面|底下)))/u;
export function spokenControlNoun(speech:string){
 const text=clean(speech).replace(end,'');
 if(text.length>160||narrationOnly(text))return;
 const command=text.replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我|给我)?(?:先|直接)?/u,'');
 const phrase=command.startsWith('在')&&currentSurface.test(command.slice(1))?command.slice(1).replace(currentSurface,''):command;
 const verb=/^(?:按一下|按一按|按下(?!方|边|面|一[页项步])|按(?!照|顺序|次序|住|着|了|过)|点击|点按|单击|点一下|点下(?!方|边|面|一[页项步])|点|聚焦到?|把光标放到|把光标移到)/u.exec(phrase)?.[0];
 if(!verb)return;
 const raw=phrase.slice(verb.length).replace(/吧$/u,'');
 if(!/^[\p{L}\p{N}_-]{1,76}$/u.test(raw)||/^(?:了|过|的是)|别|勿|取消|再按|再点|然后|接着|并且|或|还是|不想|暂缓|先停/u.test(raw))return;
 const target=raw.replace(currentSurface,'');
 return {verb,target,scoped:raw!==target||phrase!==command};
}
export function spokenButtonName(speech:string){
 const phrase=spokenControlNoun(speech);
 if(!phrase||/^(?:聚焦|把光标)/u.test(phrase.verb)||!phrase.verb.startsWith('按')&&!phrase.scoped)return;
 const name=/^(.+?)(?:按钮|按键)$/u.exec(phrase.target)?.[1];
 if(!name||/^(?:这个|那个|哪个|任意|随便|一个|一下|一按|下|了|过)$|按钮|按键/u.test(name))return;
 return name;
}

// A prefix is sufficient to block an operation, but never sufficient to
// skip observing a correction, an explanation or a second instruction.
export function pureNavigationStop(speech:string){
 const text=clean(speech).replace(end,'');
 if(!text||text.length>320||question.test(text))return false;
 if(leaveUnchanged(text))return true;
 const prefix=keep.exec(text)?.[0]??stop.exec(text)?.[0];
 if(!prefix)return false;
 const rest=text.slice(prefix.length).replace(/^[,。!]/u,'');
 return !rest||keep.exec(rest)?.[0]===rest||noFurtherAction.test(rest);
}

// A visual planner may answer any question, but a missing question mark is
// never evidence of a request. Match the user's own verb at the start, not
// a command quoted inside a story. Keep goal requests separate from retries.
export function visualOperationRequested(speech:string){
 const text=clean(speech).replace(end,'');
 if(!text||narrationOnly(text)||/(?:再|然后|接着|以及|并且|但是|改成|改为|切到|切换到|[,、;:])$/u.test(text))return false;
 const verb=text.replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我|给我)?(?:先|依次|直接|继续|再)?/u,'');
 if(/^(?:显示器|输入法|点击率|打开率|选择题|点心|点子|点头)|^(?:点击|选择|打开|切换|输入|查看|显示)(?:了|过|的是)/u.test(verb))return false;
 if(imperative(verb)||/^(?:查看|查找|查一下|找到|搜索|搜一下|筛选|筛出|排序|核实|核对|定位到|跳转到|切换|放大|缩小|刷新|翻开|翻回|上翻|下翻|向下翻|向上翻|拉到|滑到|滚到|移到|导航到)/u.test(verb)||
    /^(?:把|将|在|按).{1,100}(?:显示|隐藏|折叠|打开|选出来|找出来|筛出来|排序|放大|缩小|滑到|滚到|移到|翻到|搜索|查找|筛选)/u.test(verb))return true;
 const english=speech.normalize('NFKC').trim();
 return /^(?:please\s+)?(?:click|select|expand|collapse|show|hide|open|scroll|type|fill|find|search|switch to|go to)\s+\S/iu.test(english)&&
  !/\b(?:not|never|stop|cancel|instead|don['’]t|if|would|will|did|when|why|where|how|means?|example|quote)\b|\bthen$/iu.test(english);
}

// This identifies an unfulfilled instruction, never a target or permission.
// In particular, merely mentioning an action in a question cannot trigger a retry.
export function operationRequested(speech:string,step:number){
 const text=clean(speech);
 if(narrationOnly(text)||/发送|发布|支付|购买|删除|授权|批准|权限|安全设置|执行命令|提交|转账|安装|登录|密码|验证码/u.test(text))return false;
 if(step===1)return imperative(text);
 // A quoted or dictated field value may itself contain commas and verbs.
 if(/["'「」“”【】<>]|填写|输入|写入|键入|填入|改成|改为/u.test(text))return false;
 const clauses=parts(text).slice(0,step);
 return clauses.length===step&&clauses.every(imperative);
}
function imperative(phrase:string){
 const verb=phrase.replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我|给我)?(?:先|依次|直接)?/u,'');
 return change.test(verb)||expand.test(verb)||!!spokenButtonName(phrase)||
  /^(?:按一下|勾选|选取|填写|填入|输入|键入|写入|滚动|滑动|翻到|翻页|下拉|上滑|下滑|[向往][上下](?:滚|滑|翻))/u.test(verb)||
  /^在[\p{L}\p{N}_-]{0,61}(?:输入框|输入栏|输入区|文本框|编辑框|字段)(?:里面|中|里|内)?,?(?:随便)?写(?!了|过|着|有|的).+/u.test(verb)||
  /^(?:把|将|在).{1,100}(?:点击|点一下|切换|切到|展开|收起|勾选|选中|滚动|填写|填入|输入|键入|写入|改成|改为)/u.test(verb);
}

function names(raw:string){
 const location=raw.replace(/^(?:在)?(?:工具栏|菜单栏|导航栏|侧边栏)(?:中|上|里)?的?/u,'');
 const variants=[raw,location,location.replace(direction,''),location.replace(/^[左右](?=侧)/u,'')];
 return new Set(variants.flatMap(v=>[v,v.replace(/(?:按钮|选项卡|标签页|标签|选项)$/u,'')]).filter(Boolean));
}
// ASR may render a spoken ordinal as digits. Only equate complete named
// choices, never a position ("第几个"), a bare number or an identifier.
const ordinals=new Map<string,string>();
for(let n=1;n<=99;n++){
 const digits=' 一二三四五六七八九';
 const han=(n>=20?digits[Math.floor(n/10)]!:'')+(n>=10?'十':'')+(n%10?digits[n%10]!:'');
 ordinals.set(String(n),han);
 ordinals.set(han,String(n));
}
function alternateOrdinal(label:string){
 const match=/^第([0-9一二三四五六七八九十]+)((?![个零〇两百千万亿点一二三四五六七八九十]|(?:按钮|标签|标签页|选项|选项卡)$)\p{Script=Han}{1,24})$/u.exec(label);
 if(!match)return;
 const alternate=ordinals.get(match[1]!);
 if(alternate)return '第'+alternate+match[2];
}
function candidates(labels:Set<string>,controls:VoiceControl[]){
 const aliases=new Set<string>();
 for(const label of labels){
  const alternate=alternateOrdinal(label);
  if(alternate)aliases.add(alternate);
 }
 return controls.filter(c=>c.actions.includes('click')&&(labels.has(clean(c.label))||aliases.has(clean(c.label))));
}
// ASR can substitute homophones, split a word with punctuation, drop
// or repeat a syllable in the role suffix. Never guess a syllable in the target name.
// Only radio choices have both a mandatory confirmation and a checked state.
const sound=(s:string)=>pinyin(s,{toneType:'none',type:'array'}).join(' ');
function spokenChoice(raw:string,controls:VoiceControl[]){
 const forms=[...names(raw)].filter(x=>/^\p{Script=Han}{2,24}$/u.test(x)).map(sound);
 if(!forms.length)return;
 const suffixes=new Set(['']);
 for(const role of ['按钮','标签','标签页','选项卡','选项']){
  const syllables=sound(role).split(' ');
  suffixes.add(' '+syllables.join(' '));
  if(syllables.length>=3){
   // ASR may attach the onset of a role to the preceding word and
   // then repeat the full role. Require the entire label and suffix.
   suffixes.add(' '+syllables[0]+' '+syllables.join(' '));
   for(let i=0;i<syllables.length;i++)suffixes.add(' '+syllables.filter((_,j)=>j!==i).join(' '));
  }
 }
 const matches=controls.filter(c=>{
  const label=clean(c.label);
  if(!/^\p{Script=Han}{2,24}$/u.test(label))return false;
  const key=sound(label);
  return forms.some(v=>v.startsWith(key)&&suffixes.has(v.slice(key.length)));
 });
 const match=matches[0];
 return matches.length===1&&match?.role==='AXRadioButton'&&match.actions.includes('click')?match:undefined;
}
function parts(text:string){
 return text.replace(/^(?:现在)?(?:请|麻烦)?(?:帮我)?(?:在[左右上下](?:侧|边|方))?/u,'')
  .replace(/[,、。]?(?:这?[一二两三四五六1-6]个)?(?:动作|操作)按顺序执行$/u,'')
  .replace(/这[一二两三四五六1-6]个(?:按钮|标签页|选项)$/u,'')
  .replace(/(?:然后|接着|最后|再)(?=(?:请|再|把|点|切|换|回到|选择|选中|展开|收起|打开|折叠|显示|隐藏))/gu,',')
  .split(/[,、。;]+/u).map(s=>s.replace(/^(?:请)?(?:按顺序|依次|按次序)?(?:首先|先|然后|接着|最后)?(?:再)?/u,''));
}
function toggle(phrase:string,prior?:Target){
 const postfix=/^把(.+?)(?:重新|再)?(展开|收起|折叠|显示|隐藏|打开)(?:来)?$/u.exec(phrase);
 const prefix=expand.exec(phrase);
 let object=postfix?.[1]??prefix?.[2];
 let verb=postfix?.[2]??prefix?.[1];
 if(!verb||!object)return;
 if(object==='它'){
  const previous=prior&&expand.exec(prior.label);
  if(!previous)return;
  object=previous[2]!;
  if(verb==='打开'&&previous[1]==='收起')verb='展开';
 }
 const options=names(clean(object));
 const verbs=verb==='折叠'?['折叠','收起']:verb==='打开'?['打开','展开']:[verb];
 return {options:new Set(verbs.flatMap(v=>Array.from(options,name=>v+name)))};
}

// Compare monosyllables with a stop + liquid onset and a final stop.
// Preserve voicing at both edges. Allow a trailing vowel glide only when
// the full onset and the first vowel are an exact match.
function matchingStops(label:string,heard:string){
 const pattern=/^([bdgptk])([rl][aeiou])([iuyw]?)([bdgptk])$/u;
 const a=pattern.exec(label),b=pattern.exec(heard);
 if(!a||!b||a[2]!==b[2])return false;
 const voiced=(letter:string)=>'bdg'.includes(letter);
 if(voiced(a[4]!)!==voiced(b[4]!))return false;
 return a[3]===b[3]?voiced(a[1]!)===voiced(b[1]!):a[1]===b[1]&&(!a[3]||!b[3]);
}

const unsafeDisclosureWord=(s:string)=>!/^[a-z]{3,32}$/u.test(s)||dangerousVoiceControl.test(s)||
 /^(?:stop|cancel|no|not|never|pause|deny|reject|refuse|skip|undo)$/u.test(s);

// A floating launcher may expose only the panel name. Its structural
// evidence must survive the fresh observation. Never infer it by sound.
function panelLauncher(name:string,controls:VoiceControl[]){
 const exactWord=/^[\p{L}\p{M}]{2,24}$/u.test(name)&&/[^a-z]/u.test(name)&&!dangerousVoiceControl.test(name)&&
    !/^(?:取消|拒绝|停止|暂停|返回|向前|向后|展开|收起|显示|隐藏|打开|关闭|折叠|撤销|不|别|勿)/u.test(name);
 if(controls.length>=100||(!exactWord&&unsafeDisclosureWord(name))||
    /^(?:back|forward|next|previous|expand|collapse|show|hide)$/u.test(name))return;
 const marked=controls.filter(c=>c.panelLauncher===true);
 const button=marked[0];
 if(marked.length!==1||!button||button.role!=='AXButton'||button.actions.length!==1||button.actions[0]!=='click'||
    !(exactWord?/^[\p{L}\p{M}]{2,24}$/u:/^[A-Za-z]{3,24}$/u).test(button.label)||clean(button.label)!==name)return;
 const conflicts=new Set([name,'展开','收起','展开'+name,'收起'+name,'显示'+name,'隐藏'+name,'打开'+name,'折叠'+name]);
 for(const other of controls){
  if(other===button)continue;
  if(other.id===button.id)return;
  for(const label of names(clean(other.label))){
   if(conflicts.has(label))return;
   const explicit=/^展开([a-z]{3,32})$/u.exec(label);
   if(explicit&&matchesDisclosureWord(explicit[1]!,name))return;
  }
 }
 return button;
}

// Dictation can separate individually pronounced letters with commas and
// group a pair as an initialism. A fragment that is itself a control or a
// disclosure target makes the spelling ambiguous, including on refresh.
function spelledLauncher(name:string,controls:VoiceControl[]){
 const button=panelLauncher(name,controls);
 if(!button)return;
 for(const other of controls){
  if(other===button)continue;
  for(const label of names(clean(other.label))){
   const part=label.replace(/^(?:展开|收起|显示|隐藏|打开|折叠)/u,'').replace(/按钮$/u,'');
   if(/^(?:点击|点按|单击|按钮)$/u.test(label)||part&&name.includes(part))return;
  }
 }
 return button;
}

function spelledDisclosure(speech:string,controls:VoiceControl[]){
 const match=/^请?(?:(点击|点按|单击)[,。]?[ \t]*)?展开[,。]?[ \t]*([a-zA-Z]+(?:[ \t,]+[a-zA-Z]+){2,23})(?:[ \t]*(?:[,。][ \t]*)?(按钮))?[。.!]?$/u.exec(speech.normalize('NFKC').trim());
 if(!match||Boolean(match[1])!==Boolean(match[3]))return;
 const parts=match[2]!.split(/[ \t,]+/u);
 if(parts.filter(p=>p.length===1).length<2||parts.some(p=>p.length!==1&&!/^[A-Z]{2}$/u.test(p)))return;
 const name=parts.join('').toLowerCase();
 const button=spelledLauncher(name,controls);
 if(!button)return unclear();
 return {targets:[{role:button.role,label:button.label,panelLauncher:true,spelled:true}]} satisfies Navigation;
}

// Only a named, reversible button can offer its actual label for confirmation.
// Keep the original transcript and use the visible name for the approval.
function disclosureCandidate(verb:string,heard:string,controls:VoiceControl[]):Navigation{
 if(controls.length>=100)return unclear();
 const options=controls.filter(c=>clean(c.label).startsWith(verb));
 const target=options[0];
 if(options.length!==1||!target||target.role!=='AXButton'||!target.actions.includes('click'))return unclear();
 const word=clean(target.label).slice(verb.length);
 if(unsafeDisclosureWord(heard)||unsafeDisclosureWord(word)||dangerousVoiceControl.test(target.label)||
    !target.label.startsWith(verb)||/[a-z]\s+[a-z]/iu.test(target.label))return unclear();
 if(!matchesDisclosureWord(word,heard))return unclear();
 const conflict=new Set([word,heard,inverse[verb]+word,inverse[verb]+heard]);
 if(controls.some(c=>conflict.has(clean(c.label).replace(/按钮$/u,''))))return unclear();
 return {targets:[{role:target.role,label:target.label}]};
}

function matchesDisclosureWord(word:string,heard:string){
 const cluster=/^[bcdfghjklmnpqrstvwxyz](?=[bcdfghjklmnpqrstvwxyz][aeiou])/u;
 const label=word.replace(/ck$/u,'k'),spoken=heard.replace(/ck$/u,'k');
 const stem=label.replace(cluster,'');
 const initial=stem!==label&&stem.length>=3&&stem===spoken.replace(cluster,'');
 // A weak final consonant can be lost or substituted after a vowel.
 // The two single-edge rules must never be combined.
 const ending=/(?<=[aeiou])[bcdfghjklmnpqrstvwxyz]$/u;
 const prefix=label.replace(ending,'');
 // The recognizer may spell the final consonant with a silent e. Require
 // the full initial cluster and the same vowel, with no other correction.
 const finalSound=spoken.replace(/^([bcdfghjklmnpqrstvwxyz]{2}[aeiou][bcdfghjklmnpqrstvwxyz])e$/u,'$1');
 const terminal=prefix!==label&&prefix.length>=3&&prefix===finalSound.replace(ending,'');
 return /[aeiou]/u.test(label)&&label.length>=3&&
  (label===spoken||initial||terminal||matchingStops(label,spoken));
}

// Bind names from the final utterance to visible controls. The plan never
// holds an AX token or a numeric ID across observations.
export function spokenNavigation(speech:string,controls:VoiceControl[]):Navigation|undefined{
 let text=clean(speech).replace(end,'');
 if(!text||text.length>320||question.test(text)||/["'「」“”【】<>{}]/u.test(text))return;
 if(keep.test(text)||leaveUnchanged(text))
  return blocked('已停止本轮，不会继续操作。');
 if(stop.test(text)){
  // A correction needs a separate, affirmative command. Never treat the
  // body of a negation as the new target.
  const rest=text.replace(stop,'');
  const correction=/^(?:[,。!](?:不要|别)(?:切换到|点击|选择|切到|换到)[^,。!]{1,40})?[,。!]请((?:切回|换回|回到|恢复到)[^,。!]+)$/u.exec(rest);
  if(!correction||/(?:转述|执行|复述|说|收到|听到|响应|引用)/u.test(rest))return blocked('已停止本轮，不会继续操作。');
  text=correction[1]!;
 }
 if(narrationOnly(text))return;
 const buttonName=spokenButtonName(text);
 if(buttonName){
  if(dangerousVoiceControl.test(buttonName)||controls.length>=100)return unclear();
  const matches=controls.filter(c=>c.role==='AXButton'&&[buttonName,buttonName+'按钮',buttonName+'按键'].includes(clean(c.label)));
  const target=matches[0];
  if(!target)return {...unclear(),missing:true};
  if(matches.length!==1||!target.actions.includes('click')||dangerousVoiceControl.test(target.label))return unclear();
  return {targets:[{role:target.role,label:target.label}]};
 }
 // A clipped utterance may contain only the verb. It does not identify
 // a target, even when there is only one likely match in this window.
 if(/^(?:请|麻烦)?(?:你)?(?:帮我)?(?:先)?(?:展开|显示|打开|隐藏|切换到|切换至|选择|点击|点按|单击)$/u.test(text))
  return blocked('只听到了操作，没听清目标。请再说一次操作和控件名称。');
 // Composite requests involving content, input or scrolling need the full scene.
 if(/填写|输入|写入|勾选|滚动|查找|搜索|阅读|并告诉/u.test(text))return;
 const spelled=spelledDisclosure(speech,controls);
 if(spelled)return spelled;
 // A pause can separate a disclosure verb and a complete Latin name.
 // Do not join a split word, a list of controls or two instructions.
 const named=/^(?:请)?(?:展开([\p{L}\p{M}]{2,24})|(?:点击|点按|单击)展开([\p{L}\p{M}]{2,24})按钮)$/u.exec(text);
 const subject=named?.[1]??named?.[2];
 if(subject&&/[^a-z]/u.test(subject)&&!subject.endsWith('按钮')&&!/\p{L}\s+\p{L}/u.test(speech.replace(/^(?:请)?(?:(?:点击|点按|单击))?展开\s*/u,'').replace(/\s*按钮[。.!！]*$/u,''))){
  const button=panelLauncher(subject,controls);
  if(button)return {targets:[{role:button.role,label:button.label,panelLauncher:true}]};
 }
 const disclosure=/^(?:请[。,]?)?(?:(?:点击|点按|单击)[。,]?)?(展开|收起|显示|隐藏)([。,]?)([a-z][a-z0-9]*)(?:[。,]?(按钮))?$/u.exec(text);
 if(disclosure){
  const [,verb,separator,name,suffix='']=disclosure;
  if(!verb||!name)return unclear();
  if(separator&&controls.some(c=>clean(c.label)===verb))return unclear();
  const exact=names(verb+name+suffix);
  if(!controls.some(c=>exact.has(clean(c.label)))){
   if(/[a-z]\s+[a-z]/iu.test(speech.normalize('NFKC')))return unclear();
   if(/^(?:请)?(?:展开[a-z]+|(?:点击|点按|单击)展开[a-z]+按钮)$/u.test(text)){
    const button=panelLauncher(name,controls);
    if(button)return {targets:[{role:button.role,label:button.label,panelLauncher:true}]};
   }
   return disclosureCandidate(verb,name,controls);
  }
  text=text.replace(/[。,]/gu,'');
 }
 // Match whole words in a single selection. Never join a split name or verb.
 const split=/^(?:请([。,])?)?(?:点击|点按|单击|选择|选中|切换到|切换至|切到|切回)([。,])?(?:([左右][侧边])[。,]?)?(?:([上下]方)[。,]?)?(的)?(\p{Script=Han}{2,24})(按钮|标签页|标签|选项卡|选项)$/u.exec(text);
 if(split&&(split[1]||split[2])){
  const [,,,side='',vertical='',de='',label,suffix]=split;
  const position=[side,vertical].filter(Boolean);
  if(!label||!suffix||de&&!position.length||narrationOnly(label)||imperative(label)||dangerousVoiceControl.test(label)||
     /^(?:停|不|别|勿|取消|拒绝)/u.test(label)||controls.some(c=>position.includes(clean(c.label))))return unclear();
  const found=spokenChoice(side+vertical+de+label+suffix,controls);
  if(!found||clean(found.label)!==label)return unclear();
  return {targets:[{role:found.role,label:found.label}]};
 }
 const phrases=parts(text);
 // A homophone of an order word can only qualify an explicit verb and
 // a counted list. Never infer a verb, change a single target or permit
 // a button without a separately confirmed, verifiable selection state.
 const order=phrases[0]?.match(/^(\p{Script=Han}{2,3})(?=点击|点按|选择|选中|切换到|切换至)/u)?.[1];
 const spokenOrder=!!order&&/这[二两三四五六2-6]个(?:按钮|标签页|选项)$/u.test(text)&&
  ['依次','按顺序','按次序'].some(word=>sound(word)===sound(order));
 if(spokenOrder)phrases[0]=phrases[0]!.slice(order.length);
 // Join a trailing single syllable only when the entire phrase resolves
 // phonetically to a labelled choice and its spoken role.
 if(phrases.length===2&&/^\p{Script=Han}$/u.test(phrases[1]!)&&text.endsWith(','+phrases[1])){
  const first=phrases[0]!,verb=change.exec(first);
  if(verb){
   const name=first.slice(verb[0].length),candidate=spokenChoice(name+phrases[1],controls);
   if(candidate&&![...names(name)].some(n=>controls.some(c=>clean(c.label)===n)))
    return {targets:[{role:candidate.role,label:candidate.label}]};
  }
 }
 if(!phrases[0]||!change.test(phrases[0])&&!toggle(phrases[0]))return;
 const count=/(?<!第)([一二两三四五六1-6])个(?:按钮|标签页|选项|动作|操作)(?:按顺序执行)?$/u.exec(text)?.[1];
 if(count){
  const number=count==='两'?2:Number(count)||'一二三四五六'.indexOf(count)+1;
  if(phrases.length!==number)return blocked('控件数量和口述不一致，未执行。请逐个说出控件名称。');
 }
 if(phrases.some(p=>!p))return;
 const targets:Target[]=[];
 let list=false;
 for(const phrase of phrases){
  const direct=change.exec(phrase);
  const action=direct?undefined:toggle(phrase,targets.at(-1));
  if(!direct&&!action&&!list)return;
  const labels=action?.options??names(phrase.slice(direct?.[0].length??0));
  const matches=candidates(labels,controls);
  if(matches.length===1&&!labels.has(clean(matches[0]!.label))&&
     (!direct||phrases.length!==1||!['AXCheckBox','AXRadioButton'].includes(matches[0]!.role)))return unclear();
  if(matches.length>1)return unclear();
  let target:Target|undefined;
  // The leading verb also governs the following names in a spoken list.
  const choice=direct||(!action&&list);
  const found=matches[0]??(choice?spokenChoice(phrase.slice(direct?.[0].length??0),controls):undefined);
  if(spokenOrder&&found?.role!=='AXRadioButton')return unclear();
  if(found&&(dangerousVoiceControl.test(found.label)||dangerousVoiceControl.test(clean(found.label))))return unclear();
  // A checkbox has a readable postcondition in both directions. Only a
  // single explicit click toggles it. Never invert a request to select it.
  if(found?.role==='AXCheckBox'&&direct&&/^(?:点击|点按|单击|点一下)$/u.test(direct[0])&&phrases.length===1){
   if(found.value===undefined)return;
   if(found.value!=='已选中'&&found.value!=='未选中')return unclear();
   return {targets:[{role:found.role,label:found.label,checkbox:found.value}]};
  }
  if(found&&!['AXRadioButton','AXButton'].includes(found.role))return;
  if(found){
   target={role:found.role,label:found.label};
  }else if(action&&targets.length){
   // The inverse of a disclosure is exposed only after its first click.
   const last=targets.at(-1)!;
   const old=expand.exec(last.label),verb=old&&inverse[old[1]!];
   if(old&&last.role==='AXButton'&&verb&&labels.has(clean(verb+old[2])))target={role:last.role,label:verb+old[2]};
  }
  if(!target){
   // A named control disappearing must not let a planner choose an unrelated ID.
   const descriptive=/颜色|[色角]|图案|带有|图标旁|第.+个|最[左右上下]|附近|旁边|开头|结尾/u.test(phrase);
   if(descriptive)return;
   if(direct&&!targets.length&&phrases.length===1&&!count&&!spokenOrder)return {...unclear(),missing:true};
   if(targets.length||direct||/^(?:展开|收起|显示|隐藏)[a-z]+(?:按钮)?$/u.test(phrase))return unclear();
   return;
  }
  if(targets.length>=controlStepLimit-1||targets.some(t=>t.label===target.label))return blocked('请分开说出重复操作或过长的操作。');
  targets.push(target);
  list=!!direct||(!action&&list);
 }
 return {targets};
}

export function navigationStep(plan:Navigation,step:number,controls:VoiceControl[]):ControlPlan{
 const target=plan.targets[step-1];
 const verified=step-1;
 const answer=(text:string):ControlPlan=>({action:'answer',text});
 if(plan.notice)return answer(plan.notice);
 if(!target)return answer('已逐步核对 '+verified+' 步操作。'+plan.targets.map(t=>'「'+t.label+'」').join(' → '));
 const matching=candidates(new Set([clean(target.label)]),controls);
 const current=matching[0];
 if(matching.length!==1||!current||current.role!==target.role||current.label!==target.label||target.checkbox!==undefined&&current.value!==target.checkbox||
    target.panelLauncher&&(target.spelled?spelledLauncher:panelLauncher)(clean(target.label),controls)!==current)
  return answer('已核对 '+verified+' 步。下一项控件已变化，已停止。');
 if(current.role==='AXRadioButton'&&current.value!=='未选中'){
  if(current.value==='已选中'&&plan.targets.length===1)return answer('「'+target.label+'」已经选中，无需切换。');
  return answer('已核对 '+verified+' 步。下一项选中状态与预期不符，已停止。');
 }
 return {action:'click',id:current.id};
}
