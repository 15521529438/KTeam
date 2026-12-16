export const manualSendHint='消息未发送。请核对收件人和内容后手动发送。';

// Only the user's direct request can trigger the manual-send hint. A model
// response or text encountered on screen cannot request this special pointer.
export function asksToSend(question:string){
 const q=question.normalize('NFKC').trim().replace(/[.!。]+$/u,'');
 if(/[?「」『』“”‘’"'《》【】\x60]|不|别|无需|取消|停止|暂停|算了|禁止|勿|没|先等|暂缓/u.test(q)||
    /是否|怎样|怎么|如何|哪|谁|多少|几时|何时|什么|能否|吗|呢|如果|假如|之前|以后/u.test(q)||
    /引用|复述|解释|举例|意思|这句话|草稿|演示|教我|告诉|讲解|说说|描述|查看|朗读|翻译|模拟/u.test(q)||
    /\b(?:not|never|stop|cancel|why|what|where|how|who|whom|when|if|quote|example)\b/iu.test(q))return false;
 if(/^(?:please\s+)?send\s+(?:(?:the|a|this|my)\s+)?(?:message|text)(?:\s+to\s+[^.?!]+|[:,].+)?$/iu.test(q))return true;
 const command=q.replace(/\s+/gu,'').replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我)?/u,'').replace(/吧$/u,'');
 return /^(?:(?:给|向)[\p{L}\p{N}·._-]{1,40})?(?:发|发送)(?:一|这|那)?(?:条|个|则)?(?:消息|短信|信息)(?:[,:给说].+)?$/u.test(command)||
  /^(?:把|将)(?:这|那)?(?:条|个|则)?(?:消息|短信|信息)(?:发送|发出|发)(?:出去|出|给.+)?$/u.test(command);
}
