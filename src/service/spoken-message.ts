import {pinyin} from 'pinyin-pro';
import {sensitiveEntry} from './spoken-entry.js';

type MessageDraft={app?:string;name?:string;text?:string};
const current=/^(?:当前|这个|本)(?:会话|对话|聊天|聊天窗口)$/u;
const message=/^(?:(?:给|向)\s*(.{1,44}?)\s*[，,]?\s*)?(?:发送|发)\s*(?:一?(?:个|条|则|段))?(?:文字|文本)?(?:消息|信息|私信|短信)(.*)$/u;
const intro=/^(?:就说|说|告诉[他她]|(?:消息)?(?:内容|正文)(?:是|为)?)\s*[，,：:]?\s*/u;
const quoted=/^(?:“(.*)”|「(.*)」|『(.*)』|"(.*)")[。.]?$/u;
const ending=/(?:消息|内容|正文)?(?:的)?(?:后面|末尾|最后|结尾)(?:再)?(?:带上|附上|加上|追加|添加)/u;
const suffix=new RegExp(ending.source+String.raw`\s*[：:]?\s*(\[[^\[\]]{1,32}\]|【[^【】]{1,32}】|（[^（）]{1,32}）|\([^()]{1,32}\)|“[^“”]{1,32}”|「[^「」]{1,32}」|"[^"]{1,32}")[。.]?$`,'u');
// Dictation may spell out the delimiters. Only interpret a complete,
// explicitly appended pair. Never substitute words in the body or name.
const spokenTag=new RegExp(ending.source+String.raw`\s*[，,：:]?\s*左(中|方)括号\s*[，,]?\s*([\p{L}\p{N}_-]{1,32})\s*[，,]?\s*右\1括号[。.]?$`,'u');

const compact=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'');
const chatSounds=new Set(['会话','对话','聊天'].map(word=>pinyin(word,{toneType:'num'})));
function currentPrefix(command:string){
 const exact=/^在(?:当前|这个|本)(?:会话|对话|聊天窗口|聊天)(?:里面|里|中)?[，,\s]*/u.exec(command);
 if(exact)return exact[0];
 // Only recover the UI noun in a complete current-chat dictation prefix.
 // Never resolve an app, a recipient, the action or the body by sound.
 const prefix=/^[在再](?:当前|这个)(\p{Script=Han}{2})(?:里面|里|中)[，,\s]*(?=发送?(?:一条)?(?:消息|信息)[，,\s]*(?:就说|说|内容|正文))/u.exec(command);
 if(prefix&&chatSounds.has(pinyin(prefix[1]!,{toneType:'num'})))return prefix[0];
}
function recipient(raw:string){
 const name=raw.trim().replace(/^(?:【([^【】]+)】|「([^「」]+)」|“([^“”]+)”)$/u,'$1$2$3').trim();
 const token=compact(name);
 if(!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ·._-]{0,39}$/u.test(name)||sensitiveEntry(name)||
    /[\p{L}\p{N}](?:和|跟|与|及|或)[\p{L}\p{N}]|\p{Script=Han} +\p{Script=Han}|\b(?:and|or)\b/iu.test(name)||
    /然后|再给|同时|分别|一起|顺便|还有|以及|或者|所有|大家|群发|抄送|帮我|给我|不要|别发|取消|转发|发给|回复|打开|点击|切换|(?:别|勿|不|没|未|暂缓|拒绝|禁止|不必|不用|不许|不再|不想|不得|还没有|自动)$/u.test(token)||
    /^(?:他|她|它|我|你|他们|她们|同事们|所有人|对方|上一个|下一个|这个人|那个人|群里|全体)$/u.test(token))return;
 return name;
}

function literal(raw:string){
 const match=quoted.exec(raw);
 if(match)return match.slice(1).find(v=>v!==undefined);
 if(/^[“「『"]|[”」』"]$/u.test(raw))return;
 return raw;
}

// Only identify a recipient and verbatim draft. No recipient means this
// conversation. An absent text means the speaker still needs to supply it.
export function spokenMessage(speech:string):MessageDraft|undefined{
 if(speech.length>700||/[\p{C}\p{Zl}\p{Zp}]/u.test(speech))return;
 const command=speech.trim().replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我)?(?:直接)?\s*/u,'');
 const here=currentPrefix(command);
 const where=here?undefined:/^在(.{1,40}?)(?:里|中)?[，,\s]*(?=给|向)/u.exec(command);
 const match=message.exec(command.slice(here?.length??where?.[0].length??0));
 if(!match||here&&match[1])return;
 let target=match[1],tail=match[2]!.trim();
 if(tail.startsWith('给')){
  if(target||here)return;
  const to=/^给\s*(.{1,44}?)(?=[，,：:。!！]|就说|说|(?:消息)?(?:内容|正文)[是为]|$)(.*)$/u.exec(tail);
  if(!to)return;
  target=to[1];tail=to[2]!.trim();
 }
 const draft:MessageDraft={};
 const qualified=target&&/^(.+?)(?:里|中)的(.+)$/u.exec(target);
 if(qualified&&where)return;
 if(qualified||where){
  const app=recipient(qualified?qualified[1]!:where![1]!);
  if(!app)return;
  draft.app=app;
  if(qualified)target=qualified[2];
 }
 if(target&&!current.test(target)){
  const name=recipient(target);
  if(!name)return;
  draft.name=name;
 }
 if(/^(?:吧)?[。.!！]?$/u.test(tail))return draft;
 if(!/^[，,：:“「『"]/u.test(tail)&&!intro.test(tail))return;
 const body=tail.replace(/^[，,：:]\s*/u,'').replace(intro,'');
 if(!body||/^[。.!！…]+$/u.test(body))return draft;
 const spelled=spokenTag.exec(body);
 if(spelled&&spelled[2]!.includes('括号'))return;
 const last=spelled??suffix.exec(body);
 const raw=last?body.slice(0,last.index).trimEnd().replace(/[，,]$/u,'').trimEnd():body;
 if(!raw&&last)return draft;
 if(ending.test(raw))return;
 const content=literal(raw),tag=spelled?'['+spelled[2]+']':last?literal(last[1]!):'';
 if(!content?.trim()||tag===undefined)return;
 const text=content+tag;
 // Noun phrases about messaging and an explicit no-reply note are not
 // additional commands. Only mask them for checks, never in the draft.
 const checks=text.normalize('NFKC')
  .replace(/(消息|信息|短信|私信|邮件|通知)的?(?:发送|回复)(?=测试|功能|流程|演示|记录|状态|时间|结果|性能|速度)/gu,'$1')
  .replace(/(?:无需|不必|不用|不需要)(?:再)?回复(?=$|[\s\p{P}])/gu,'');
 const normalized=compact(checks);
 if(text.length>500||sensitiveEntry(checks)||!/[^\p{P}\s]/u.test(text)||
    /(?:https?:|www\.)|@|(?:\d[ -]?){6,}|保密|机密|隐私|手机号|安全码|信用卡|收款码/iu.test(normalized)||
    /发给|发出|转发|群发|抄送|再发|也发|发(?:个|一条|条|则)?(?:消息|短信|私信)|回复|点击|按下|回车|打开|粘贴|切换|然后|接着|同时|顺便|再给|再把|并且|另外给|告诉(?:他|她|他们)|取消|算了|改口|不对|说错|重新发|先别|不要发|别发|不发|不用发|暂停|停止/u.test(normalized)||
    /^(?:给|向|帮我|替我|请帮|写一|生成|随便|问一下|问问|告诉|怎么|如何|能否|是否|如果|例如|比如|引用|转述|复述|解释|朗读|举例|别|不要|不用|不是|吗|呢|叫你|这句话)/u.test(normalized))return;
 return {...draft,text};
}
