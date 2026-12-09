import {fields,KTeamError,record} from '../src/errors.js';

const validBotId=/^[a-zA-Z0-9_-]{8,128}$/;

function targetId(value:unknown):string|undefined{
 if(value===undefined||value==='')return;
 if(typeof value!=='string'||value.length>2048)throw new KTeamError('grok_bot_target_invalid');
 const target=value.trim();
 if(!target)return;
 if(validBotId.test(target))return target;
 let link:URL;
 try{link=new URL(target);}catch{throw new KTeamError('grok_bot_target_invalid');}
 const parts=link.pathname.split('/').filter(Boolean);
 const id=link.protocol==='grokbot:'&&link.hostname==='app'&&link.pathname==='/v1/prompt'
  ?link.searchParams.get('id')
  :link.protocol==='https:'&&['grok.com','www.grok.com','x.ai','www.x.ai'].includes(link.hostname)&&
   !link.username&&!link.password&&!link.port&&['bot','bots'].includes(parts[0]??'')&&!parts.includes('plugin')
   ?parts.at(-1):undefined;
 if(!id||!validBotId.test(id))throw new KTeamError('grok_bot_target_invalid');
 return id;
}

export function grokBotDraftUrl(input:unknown):string{
 const value=record(input);fields(value,['target','text']);
 if(typeof value.text!=='string'||!value.text.trim()||value.text.length>1000||value.text.includes('\0'))
  throw new KTeamError('grok_bot_draft_invalid');
 const id=targetId(value.target),url=new URL('grokbot://app/v1/prompt');
 if(id)url.searchParams.set('id',id);
 url.searchParams.set('text',value.text.replace(/\r\n?|\n/g,' '));
 url.search=url.search.replace(/\+/g,'%20');
 return url.href;
}
