import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {AssistSettingsPage,PointAssistTarget} from '../../point-assist-access';
import './styles.css';
import './settings.css';
import './interaction.css';
import {VoiceStrip} from './voice-strip';
import {ScreenAssist} from './screen-assist';
import './point-assist.css';

type Selection={fromChat?:boolean;target?:PointAssistTarget;choices?:PointAssistTarget[]};
declare global{
 interface Window{
  pointAssist:{
   target():Promise<Selection>;
   onVoiceProgress?(callback:(value:{id:string;progress:import('./voice-strip').Progress})=>void):()=>void;
   voiceBar(input:unknown):Promise<any>;
   copyVoiceResult(result:string):Promise<void>;
   screenInChat():Promise<void>;
   onToggle(callback:()=>void):()=>void;
   choose(roomId:string):Promise<PointAssistTarget>;
   finish(settings:AssistSettingsPage|false):Promise<void>;
   fit(height:number):Promise<void>;
  };
 }
}
const panel=window.pointAssist;
const theme=window.matchMedia('(prefers-color-scheme:dark)');
const sync=()=>{document.documentElement.dataset.appTheme=theme.matches?'dark':'light';};
sync();
theme.addEventListener('change',sync);
function memberLabels(choices:PointAssistTarget[]){
 const counts=new Map<string,number>(),seen=new Map<string,number>();
 for(const {name} of choices)counts.set(name,(counts.get(name)??0)+1);
 return choices.map(choice=>{
  const {name}=choice;
  if(counts.get(name)===1)return choice;
  const number=(seen.get(name)??0)+1;
  seen.set(name,number);
  return {...choice,name:name+'（'+number+'）'};
 });
}
function Panel(){
 const [state,setState]=useState<Selection>(),[notice,setNotice]=useState('');
 const [choosing,setChoosing]=useState(false),[screen,setScreen]=useState(false);
 const [autoStart,setAutoStart]=useState(true);
 const switching=useRef(false),openingSettings=useRef(false),loading=useRef(false);
 const {target,choices}=state??{};
 function load(){
  if(loading.current)return;
  loading.current=true;setNotice('');setState(undefined);
  void panel.target().then(({target,choices,fromChat})=>{
   setState({target,fromChat,choices:choices&&memberLabels(choices)});
  },()=>setNotice('暂时无法读取协作成员，请重试。')).finally(()=>{loading.current=false;});
 }
 useEffect(load,[]);
 useEffect(()=>{
  if(!target)return panel.onToggle?.(()=>void panel.finish(false));
 },[state,target]);
 useLayoutEffect(()=>{
  const content=document.querySelector('.voice-strip,.modal.screen-assist,.point-assist-notice');
  if(!content)return;
  const observer=new ResizeObserver(()=>{
   void panel.fit(Math.ceil(content.getBoundingClientRect().height)).catch(()=>{});
  });
  observer.observe(content);
  return ()=>observer.disconnect();
 },[notice,state,screen]);
 if(!state&&!notice)return <div className="strip-loading" role="status" aria-label="读取协作成员"><i/><i/><i/></div>;
 if(!target||notice)return <div className="point-assist-notice">
  <strong>语音协作</strong>
  <p role="status">{notice||'没有可用的内置成员。请先在 KTeam 配置小K助理，或打开一位内置成员的单聊。'}</p>
  <div>{!target&&(notice||state)&&<button className="text-button" onClick={load}>重新读取</button>}
   <button className="secondary" onClick={()=>void panel.finish(false)}>关闭</button></div>
 </div>;
 async function choose(roomId:string){
  if(switching.current)return;
  switching.current=true;setChoosing(true);setAutoStart(false);
  try{setState({choices,target:await panel.choose(roomId)});}
  catch{setNotice('未能切换成员，请关闭后重新打开。');}
  finally{switching.current=false;setChoosing(false);}
 }
 function settings(page:AssistSettingsPage){
  openingSettings.current=true;
  void panel.finish(page);
 }
 if(!screen)return <VoiceStrip key={target.roomId} target={target} choices={choices} choosing={choosing} choose={choose} autoStart={autoStart}
  settings={settings} screen={()=>{
   setAutoStart(false);
   if(!state?.fromChat)setScreen(true);
   else void panel.screenInChat().catch(()=>setNotice('无法返回原会话，请关闭后重试。'));
  }}/>;
 return <ScreenAssist key={target.roomId} {...target} messages={[]} fromCall={false}
  choices={choices} onChoose={choose} choosing={choosing} onToggle={panel.onToggle}
  onClose={(_,message)=>{
   if(message){setNotice(message);return;}
   // The settings redirect follows the successful stop in this same callback.
   queueMicrotask(()=>{if(!openingSettings.current)setScreen(false);});
  }}
  openVoiceSettings={()=>settings('voice')} openModelSettings={()=>settings('models')} openComputerSettings={()=>settings('computer')}/>;
}
createRoot(document.getElementById('root')!).render(<Panel/>);
