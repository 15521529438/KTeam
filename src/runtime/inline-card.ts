import {assertRenderUiInput} from '../../runtime-core/src/a2ui/input-validator.js';
import {compileRenderUiToA2ui} from '../../runtime-core/src/a2ui/compiler.js';
import {validateA2uiMessages} from '../../runtime-core/src/a2ui/decoder.js';
import {inlineCardBlockPattern,INLINE_CARD_BODY_LIMIT} from '../protocol/inline-card.js';
import type {RenderUISection} from '../../runtime-core/src/a2ui/protocol.js';

export const inlineCardInstructions='需要比较多项数据、展示趋势、指标、日程或分步骤方案时，适合用卡片补充简短回答。只使用本轮已有或已核验的信息。用户要求纯文本、正式文档或指定交付格式时遵照该要求。用一两句说明结论，不重复卡片中的每一项。';
export const replyCardInstructions='\n'+inlineCardInstructions+' 需要卡片时，在最终自然语言回复之后附加一次 <kteam-card>{"title":"指标概览","sections":[{"kind":"metric","label":"已完成","value":3}]}</kteam-card>。sections 支持 heading(text/level)、text(content)、metric(label/value/change)、table(columns/rows)、list(items)、chart(title/chartType/points) 和 divider。仅附加有依据的结构化内容。';

export function compileInlineCard(input:unknown,taskId:string){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>key!=='title'&&key!=='sections'))throw new Error('Invalid inline card');
 const layout=assertRenderUiInput(input);
 if(!layout.sections.length)throw new Error('Empty inline card');
 const title=layout.title.trim();
 const heading:RenderUISection={kind:'heading',text:title,level:2};
 const first=layout.sections[0];
 const sections=first?.kind==='heading'&&first.text.trim()===title?layout.sections:[heading,...layout.sections];
 const compiled=compileRenderUiToA2ui({title,sections},{taskId,toolUseId:'inline'});
 if(!validateA2uiMessages(compiled.messages).ok)throw new Error('Invalid inline card surface');
 return {artifactId:compiled.surfaceId,title,content:JSON.stringify(compiled.messages)};
}

export const hideNativeCard=(text:string)=>text.replace(inlineCardBlockPattern,'').trim();

export function nativeInlineCard(text:string,taskId:string){
 const blocks=[...text.matchAll(inlineCardBlockPattern)];
 const answer=hideNativeCard(text);
 if(!blocks.length)return {text:answer};
 const [block,body,close]=blocks[0]!;
 if(blocks.length===1&&close&&block.length<=INLINE_CARD_BODY_LIMIT){
  try{
   const card=compileInlineCard(JSON.parse(body!),taskId);
   return {text:answer||card.title,card};
  }catch{/* Keep the model's ordinary answer when its optional card is invalid. */}
 }
 return {text:answer||'这次未生成可用的卡片。'};
}
