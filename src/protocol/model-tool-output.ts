export const modelToolOutputNotice='工具请求格式错误，尚未执行。';

/** Detect provider control tokens and linearly streamed tool names with JSON arguments. */
export function unexecutedModelToolOutput(text:string):boolean {
 return /<(?:(?:｜｜|\|\|)DSML(?:｜｜|\|\|)\s+(?:calls|invoke|parameter)|\/?tool_call(?:s)?\b)/iu.test(text)||
  /<(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|bash|read|write|edit|grep|glob)>\s*\{/iu.test(text);
}
