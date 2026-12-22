import {dangerousVoiceControl} from '../protocol/voice-control.js';
import {narrationOnly} from './spoken-navigation.js';

// Only an entire, affirmative request may be resolved against the local app
// inventory. A missing bare name may still refer to a button in the window.
export function spokenApplication(speech:string){
 if(speech.length>104||/[\p{C}\p{Zl}\p{Zp}]/u.test(speech)||narrationOnly(speech))return;
 const phrase=speech.normalize('NFKC').trim().replace(/[。.!！]$/u,'').trim()
  .replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我|给我)?(?:直接)?\s*/u,'');
 const action=/^(打开|启动|切换到|切到|切回|调出)(?:一下)?\s*(.+)$/u.exec(phrase);
 const inverse=/^(?:把|将)\s*(.+?)\s*(打开|启动|调出来|切到前台)$/u.exec(phrase);
 if(!action&&!inverse)return;
 const token=(action?.[2]??inverse![1]!).trim().replace(/(?:一下|吧)$/u,'').trim();
 const name=token.replace(/^(?:应用程序|应用|软件)\s*/u,'').replace(/\s*(?:这个)?(?:应用程序|应用|软件|客户端)$/u,'').trim().replace(/ +/gu,' ');
 if(!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u.test(name)||dangerousVoiceControl.test(name)||
    /也许|然后|并且|顺便|同时|接着|再(?:去|帮|开|点|把)|或者|一下再|还有|而且|不对|算了|应用程序|窗口|侧[边]?栏|工具栏|菜单|按钮|标签页|页面|网页|输入框|设置页|(?:点击|打开|切换|启动)/u.test(name))return;
 return {name,explicit:token!==name||action?.[1]==='启动'||!!inverse};
}
