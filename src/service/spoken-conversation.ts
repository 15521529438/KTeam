import {dangerousVoiceControl} from '../protocol/voice-control.js';
import {narrationOnly} from './spoken-navigation.js';

// An inbox request names its sender, not an outgoing recipient or an app.
// Match the entire utterance. Never guess a contact from pronunciation.
export function spokenConversation(speech:string){
 if(speech.length>128||/[\p{C}\p{Zl}\p{Zp}]/u.test(speech)||narrationOnly(speech))return;
 const command=speech.normalize('NFKC').trim().replace(/[。.!！]$/u,'').trim()
  .replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我|给我)?(?:直接)?\s*/u,'');
 const open=/^(?:打开|切到|切换到|进入|查看|看一下|看看|点开)(?:一下)?\s*(.+?)\s*(?:吧)?$/u.exec(command)?.[1]??
  /^(?:把|将)\s*(.+?)\s*(?:打开|点开|调出来)$/u.exec(command)?.[1];
 if(!open)return;
 // A trailing 刚 or leading 和 can be part of the person's name. A
 // missing exact row is safer than stripping a syllable to find another.
 const sender=/^(.+?)(?:\s+刚(?:刚|才)?\s*)?(?:发给我|发送给我|给我发来|给我发|发来|给我发送)(?:的)?(?:(?:最近|最新|最后)的?)?(?:一条|那条|这条)?(?:消息|信息|私信|短信)$/u.exec(open)?.[1]??
  /^(?:我(?:和|与|跟)|来自)?(.+?)的(?:对话|会话|聊天|私信|消息|聊天窗口)$/u.exec(open)?.[1];
 if(!sender)return;
 const name=sender.trim().replace(/ +/gu,' ');
 if(!/^[\p{L}\p{N}][\p{L}\p{N} ·_-]{0,39}$/u.test(name)||dangerousVoiceControl.test(name)||
    /再把|刚才|然后|并且|同时|顺便|或者|不要|别再|打开|点击|发给|发送|回复|转发|切换|输入|告诉|帮我|给我|^(?:他|她|它|我|你|他们|上面|下面|刚刚|最新|最近|所有|未读|这个|那个|第一条|上一个|下一个|全部)$/u.test(name))return;
 return name;
}
