import type {AssistText} from '../src/protocol/screen-assist.js';
import type {readVoiceApp} from './assist-capture.js';

// Match a whole question, never a command, a quoted draft or a request about a document.
export function asksForCurrentApp(value:unknown){
 if(typeof value!=='string'||value.length>160)return false;
 const text=value.normalize('NFKC').toLowerCase().replace(/[?!.。，,、\s]/gu,'');
 if(/^(?:what|which)(?:app|application)(?:is(?:open|active|this|infront)|amiusing)(?:rightnow|now)?$/u.test(text))return true;
 const question=text.replace(/^(?:你好|请问|麻烦你?|请)?(?:你能不能|你能|能不能|可以|能)?(?:帮我|给我)?(?:看一下|看看|看下|看见|看到|告诉我|说一下|识别一下|我想知道)?/u,'')
  .replace(/(?:吗|呢|呀|啊|吧)$/u,'');
 const suffix=/(?:哪一?个|(?:一个)?什么|啥)(?:应用程序|应用|软件|程序|app)(?:名称|名字)?$/u;
 const reversed=/(?:应用程序|应用|软件|程序|app)(?:名称|名字)?(?:是|叫)(?:什么|啥|哪一?个)(?:名字|名称)?$/u;
 const subject=question.replace(suffix.test(question)?suffix:reversed,'');
 if(subject===question||!subject)return false;
 const context=subject.replace(/^(?:现在|目前|当前)?(?:我这边|我?的?电脑上|这台(?:电脑|mac)上?|屏幕上|桌面上|我)?(?:现在|目前|当前)?(?:正在|在)?/u,'');
 const action=context.replace(/(?:是|叫)$/u,'').replace(/(?:了|的)$/u,'');
 if(!action)return /(?:现在|目前|当前|屏幕上|桌面上)/u.test(subject);
 return /^(?:打开着?|开着?|使用|用着?|运行|显示|处于前台|前台|这个?|它)$/u.test(action);
}

export async function answerCurrentApp(read:typeof readVoiceApp,signal:AbortSignal):Promise<AssistText>{
 const app=await read(signal).catch(()=>({kind:'unavailable' as const}));
 const name=app.kind==='self'?'KTeam':app.kind==='app'?app.name:undefined;
 return {suggestion:name?'当前前台应用是「'+name+'」。':'没能确认前台应用。请切到要识别的应用，再问一次。',tradeoff:'',draft:''};
}
