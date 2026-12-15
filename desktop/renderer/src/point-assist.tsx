import React,{useLayoutEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {PointAssistTarget} from '../../point-assist-access';
import './styles.css';
import './settings.css';
import './interaction.css';
import {ScreenAssist} from './screen-assist';
import './point-assist.css';

declare global{
 interface Window{
  pointAssist:{
   target():Promise<PointAssistTarget>;
   finish(settings:boolean):Promise<void>;
   fit(height:number):Promise<void>;
  };
 }
}
const panel=window.pointAssist;
const theme=window.matchMedia('(prefers-color-scheme:dark)');
const sync=()=>{document.documentElement.dataset.appTheme=theme.matches?'dark':'light';};
sync();
theme.addEventListener('change',sync);
const root=createRoot(document.getElementById('root')!);
function Panel({target}:{target?:PointAssistTarget}){
 const [notice,setNotice]=useState('');
 useLayoutEffect(()=>{
  const content=document.querySelector('.modal.screen-assist');
  if(!content)return;
  const observer=new ResizeObserver(()=>{
   void panel.fit(Math.ceil(content.getBoundingClientRect().height)).catch(()=>{});
  });
  observer.observe(content);
  return ()=>observer.disconnect();
 },[notice]);
 if(!target||notice)return <div className="point-assist-notice">
  <p role="status">{notice||'暂时无法打开协作，请重新从随处问打开。'}</p>
  <button className="secondary" onClick={()=>void panel.finish(false)}>关闭</button>
 </div>;
 return <ScreenAssist {...target} messages={[]} fromCall={false}
  onClose={(_,message)=>{
   if(message){setNotice(message);return;}
   // The settings redirect follows the successful stop in this same callback.
   queueMicrotask(()=>{if(!openingSettings)void panel.finish(false);});
  }}
  openComputerSettings={()=>{openingSettings=true;void panel.finish(true);}}/>;
}
let openingSettings=false;
void panel.target().then(target=>root.render(<Panel target={target}/>),()=>root.render(<Panel/>));
