/** A bounded and validated card attached to a confirmed chat response. */
export type InlineConversationCard={artifactId:string;title:string;content:string;offset:number};


export const inlineCardBlockPattern=/<kteam-card>([\s\S]*?)(<\/kteam-card>|$)/gi;
export const INLINE_CARD_BODY_LIMIT=512*1024;

/** Hide the closed JSON envelope in old agent replies without altering their stored source. */
export function inlineCardMessageText(text:string){
 let title='';
 const visible=text.replace(inlineCardBlockPattern,(block:string,body:string,close:string)=>{
  if(!close||block.length>INLINE_CARD_BODY_LIMIT)return block;
  try{
   const card=JSON.parse(body);
   if(typeof card?.title!=='string'||!card.title.trim()||!Array.isArray(card.sections))return block;
   title||=card.title.trim();
   return '';
  }catch{return block;}
 });
 return title?visible.trim()||title:visible;
}
