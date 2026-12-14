import {unexecutedModelToolOutput} from './model-tool-output.js';

export const maxMessageHtmlArtifacts=6;
const limit=512*1024;
type MessageSource={roomId?:string;messageId:string;sender:{kind:string;logicalAgentId?:string};text?:string;sourceRef?:any};
export type MessageHtmlArtifact={index:number;name:string;content:string;start:number;end:number};

// The outer html/body tags are optional in a standalone HTML document. In their
// absence require a doctype and a complete final element, never just a fragment.
function complete(content:string){
 const value=content.trim();
 if(!/^(?:<!doctype\s+html\s*>|<html(?:\s|>))/iu.test(value)||value.includes('\0')||unexecutedModelToolOutput(value))return false;
 if(/<html(?:\s|>)/iu.test(value))return /<\/html\s*>$/iu.test(value);
 if(/<body(?:\s|>)/iu.test(value))return /<\/body\s*>$/iu.test(value);
 return /<\/(?:script|style|title|svg|main|article|section|div|p|table|canvas|footer|h[1-6])\s*>$/iu.test(value);
}

function decodeData(encoded:string,base64:boolean){
 try{
  const value=decodeURIComponent(encoded);
  if(!base64)return value;
  const bytes=atob(value);
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(bytes,c=>c.charCodeAt(0)));
 }catch{return;}
}

// encodeURIComponent leaves JS parentheses intact. A plain Markdown destination
// ends at the first unmatched close. In <...>, a literal => is not the end.
function dataEnd(text:string,body:number,angled:boolean){
 let depth=0;
 for(let i=body;i<text.length;i++){
  const c=text[i];
  if(c==='\r'||c==='\n')return {next:i+1};
  if(angled){
   if(c==='>'&&text[i+1]===')')return {end:i,next:i+2};
  }else if(c==='(')depth++;
  else if(c===')'){
   if(!depth)return {end:i,next:i+1};
   depth--;
  }
 }
 return {next:text.length};
}

function fileName(before:string,label:string,content:string,index:number){
 const hints=[...before.matchAll(/`([^`\r\n]{1,72}\.html)`/giu)];
 const title=/<title(?:\s[^>]{0,256})?>([^<]{1,72})<\/title\s*>/iu.exec(content)?.[1];
 for(const hint of [label,hints.at(-1)?.[1],title]){
  if(!hint)continue;
  const base=hint.trim().replace(/\.html$/iu,'');
  if(/^[\p{L}\p{N}_][\p{L}\p{N}\p{M} _.,，。()（）-]{0,70}$/u.test(base)&&
     !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(base)&&!/[. ]$/u.test(base))return base+'.html';
 }
 return 'KTeam-'+(index+1)+'.html';
}

/** Offsets refer to the original message. Neither a path nor HTML supplied by the UI grants file access. */
export function messageHtmlArtifacts(message:MessageSource):MessageHtmlArtifact[]{
 const {sender,text,sourceRef}=message;
 if(!message.roomId||!message.messageId||sender?.kind!=='agent'||typeof sender.logicalAgentId!=='string'||!sender.logicalAgentId.trim()||
    (sourceRef!=null&&!['aimp_reply','external_agent_reply'].includes(sourceRef.kind))||sourceRef?.artifactFileId||
    typeof text!=='string'||text.length>limit||!/<html\b|<!doctype|data:text\/html/iu.test(text)||unexecutedModelToolOutput(text))return [];
 const results:MessageHtmlArtifact[]=[];
 const add=(start:number,end:number,content:string,label='')=>{
  if(!complete(content))return;
  const index=results.length;
  const before=text.slice(Math.max(0,results.at(-1)?.end??0,start-320),start);
  const name=fileName(before,label,content,index);
  results.push({index,name,content,start,end});
 };
 if(/^\s*(?:<!doctype\s+html\s*>|<html(?:\s|>))/iu.test(text)){
  add(0,text.length,text);
  return results;
 }

 // Consume whole fenced blocks, including non-HTML examples. Do not interpret
 // links in sample code or the unfinished remainder of a streaming response.
 const candidates=/^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n|\[([^\]\r\n]{1,180})\]\([ \t]*(<?)data:text\/html(?:;charset=utf-8)?(;base64)?,|(`+)/gimu;
 for(let match;results.length<maxMessageHtmlArtifacts&&(match=candidates.exec(text));){
  const start=match.index,body=candidates.lastIndex;
  const [,fence,language,label,angle,base64,ticks]=match;
  if(ticks){
   const delimiter=/`+|[\r\n]/g;
   delimiter.lastIndex=body;
   let close=delimiter.exec(text);
   while(close&&close[0]!==ticks&&close[0][0]==='`')close=delimiter.exec(text);
   if(!close)break;
   candidates.lastIndex=delimiter.lastIndex;
  }else if(fence){
   const close=/^ {0,3}(`{3,}|~{3,})[ \t]*$/gm;
   close.lastIndex=body;
   let end=close.exec(text);
   while(end&&(end[1]![0]!==fence[0]||end[1]!.length<fence.length))end=close.exec(text);
   if(!end)break;
   candidates.lastIndex=close.lastIndex;
   if(/^html(?:\s|$)/iu.test(language!.trim()))add(start,close.lastIndex,text.slice(body,end.index).replace(/\r?\n$/u,''));
  }else{
   const {end,next}=dataEnd(text,body,!!angle);
   candidates.lastIndex=next;
   if(end===undefined)continue;
   const content=decodeData(text.slice(body,end),!!base64);
   if(content!==undefined)add(start,candidates.lastIndex,content,/\.html$/iu.test(label!)?label!: '');
  }
 }
 return results;
}
