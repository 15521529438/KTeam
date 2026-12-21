/** Only a queued supplement of the same member can reuse an already published
 * Room attachment. A path is a selector only, never a filesystem capability. */
export function continuedReply(roomId:string,botId:string,job:any,prior:any,input:any){
 if(!botId||!job?.id||job.roomId!==roomId||prior?.roomId!==roomId||prior.state!=='delivered'||
    input?.status!=='queued'||input.independentAt!=null||input.queuedJobId!==job.id||
    input.messageId!==job.originId||input.jobId!==prior.id||prior.id===job.id||
    input.botId&&input.botId!==botId)return;
 return prior.results?.find((result:any)=>result.botId===botId&&result.messageId&&result.taskRef);
}

export function fileLinkTargets(body:string,name:string){
  const paths=new Set<string>();
  for(const match of body.matchAll(/\]\((?:<([^<>\r\n]+)>|([^()\s]+))\)/gu)){
   try{
    const path=decodeURIComponent((match[1]??match[2]!).replace(/^file:\/\/\//i,'/')).replaceAll('\\','/');
    if(/^(?:\/(?!\/)|[a-z]:\/)/i.test(path)&&!/[?#\0]/.test(path)&&path.endsWith('/'+name))paths.add(path);
   }catch{/* malformed URL */}
  }
  return paths;
}

export function repeatedFileLink(original:string,followup:string,name:string){
 const before=fileLinkTargets(original,name),after=fileLinkTargets(followup,name);
 return before.size===1&&after.size===1&&before.has([...after][0]!);
}
