import {useEffect,useRef,useState} from 'react';
import {Check} from 'lucide-react';
import {api,explain,type Bot} from './api';
import {Avatar,Modal} from './components';
import type {TeamRolesState} from '../../../src/service/team-roles';

export function TeamCoordinatorPicker({roomId,bots,roles,onChanged,onClose}:{roomId:string;bots:Bot[];roles?:TeamRolesState|null;onChanged:(roles:TeamRolesState|null)=>void;onClose:()=>void}){
 const [saving,setSaving]=useState(false),[error,setError]=useState('');
 const active=useRef(true),pending=useRef(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 async function choose(botId:string){
  if(pending.current)return;
  pending.current=true;setSaving(true);setError('');
  try{
   const snapshot=roles===undefined?(await api.teamRoles(roomId)).roles:roles;
   if(!active.current)return;
   const result=await api.assignTeamCoordinator({roomId,coordinatorBotId:botId,expectedRevision:snapshot?.revision??0,requestId:crypto.randomUUID()});
   onChanged(result.roles);
   if(active.current)onClose();
  }catch(error){
   if(active.current){
    setError(explain(error));
    await api.teamRoles(roomId).then(result=>onChanged(result.roles)).catch(()=>{});
   }
  }finally{
   pending.current=false;
   if(active.current)setSaving(false);
  }
 }
 return <Modal title="选择负责人" className="coordinator-picker" onClose={()=>{if(!pending.current)onClose();}}>
  <p className="muted">未点名的消息由负责人先接续。</p>
  {bots.map(bot=>{
   const current=bot.id===roles?.coordinatorBotId;
   return <button key={bot.id} type="button" className="coordinator-choice" aria-current={current||undefined} disabled={saving||current} onClick={()=>void choose(bot.id)}>
    <span aria-hidden="true"><Avatar {...bot}/></span><strong>{bot.name}</strong>{current&&<span className="coordinator-current"><Check size={15}/>当前负责人</span>}
   </button>;
  })}
  {!bots.length&&<p className="muted">暂无可选成员。</p>}
  {saving&&<p className="muted" role="status">正在保存负责人…</p>}
  {error&&<p className="flow-error" role="alert">{error}</p>}
 </Modal>;
}

export function TeamRolesPanel({bots,roles}:{bots:Bot[];roles?:TeamRolesState|null}){
 const coordinator=bots.find(bot=>bot.id===roles?.coordinatorBotId),spokesperson=bots.find(bot=>bot.id===roles?.spokespersonBotId);
 return <section className="workspace-section team-roles" aria-label="团队分工与负责人"><h3>团队分工</h3>
  {roles?.status==='planning'?<p role="status">正在根据成员名称和群内方向判断分工…</p>:roles?.status==='needs_choice'?<p>{spokesperson?.name??'一位成员'}会协助确认负责人。成员职责相近，请选一位统筹。</p>:roles?.status==='unavailable'?<p>暂时未能判断分工，你可以先选一位负责人。</p>:coordinator?<p><strong>{coordinator.name}</strong> · 统筹负责人{roles?.coordinatorSource==='inferred'?'（根据成员角色判断）':'（你指定的）'}</p>:<p>根据成员名称和当前方向判断分工。</p>}
  <p className="muted">未点名的消息由负责人先接续，已有工作按原分工继续。也可以在群里说“以后由 CTO 牵头”。</p>
  {roles?.duties&&<dl>{bots.map(bot=><div key={bot.id}><dt>{bot.name}</dt><dd>{roles.duties[bot.id]??'待明确分工'}</dd></div>)}</dl>}
 </section>;
}
