import {useId} from 'react';
import type {BotFamily} from '../../../src/bot-appearance';
import k from '../public/brand/bot-v3/k-front.svg?raw';
import dev from '../public/brand/bot-v3/dev-front.svg?raw';
import design from '../public/brand/bot-v3/design-front.svg?raw';
import pm from '../public/brand/bot-v3/pm-front.svg?raw';
import data from '../public/brand/bot-v3/data-front.svg?raw';
import qa from '../public/brand/bot-v3/qa-front.svg?raw';

// Read only the geometry and colors of our bundled artwork. Each face needs its own clip ID.
const sources={k,dev,design,pm,data,qa};
function readArt(family:BotFamily){
 const svg=new DOMParser().parseFromString(sources[family],'image/svg+xml');
 function path(selector:string){
  const node=svg.querySelector(selector);
  return {d:node?.getAttribute('d')??'',fill:node?.getAttribute('fill')??'',opacity:node?.getAttribute('opacity')??undefined};
 }
 return {shell:path('.av-shell'),shade:path('path[opacity]'),mask:path('.av-mask'),left:path('.av-eye-left'),right:path('.av-eye-right')};
}
const art=new Map<BotFamily,ReturnType<typeof readArt>>();

export default function AvatarFace({family}:{family:BotFamily}){
 const clip=useId();
 let face=art.get(family);
 if(!face){face=readArt(family);art.set(family,face);}
 if(!face.shell.d||!face.mask.d||!face.left.d||!face.right.d)return null;
 return <svg className="avatar-face" viewBox="0 0 100 100" aria-hidden="true">
  <defs><clipPath id={clip}><path d={face.shell.d}/></clipPath></defs>
  <g className="avatar-lean">
   <path {...face.shell}/>
   <g clipPath={'url(#'+clip+')'}>
    <path {...face.shade}/>
    <g className="avatar-turn">
     <path {...face.mask}/>
     <g className="avatar-look">
      <g className="avatar-blink"><path {...face.left}/><path {...face.right}/></g>
     </g>
    </g>
   </g>
  </g>
 </svg>;
}
