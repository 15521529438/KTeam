import React,{useState} from 'react';
import {Plus,Trash2} from 'lucide-react';
import {noteSources,obstacleLabels,type FollowupAction,type FollowupChange,type FollowupPlan,type Obstacle,type OutcomeView} from '../../../src/protocol/business-followup';

export const changeLabels={
 plan:'调整安排',note:'补充事实',decide:'记录决定',take:'记录接手',report:'回填结果',
 reconcile:'核对原操作',accept:'记录验收',correct:'更正结果',close:'记录未达或未核实'
} satisfies Record<FollowupChange['kind'],string>;
export const choices={prepare:'先做准备',wait:'继续等待',change:'提出调整目标'};
export type ChangeKind=FollowupChange['kind'];

const pad=(value:number)=>String(value).padStart(2,'0');
export function localTime(timestamp:number){
 const d=new Date(timestamp);
 return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
}
const get=(data:FormData,name:string)=>String(data.get(name)??'').trim();
function readTime(value:string){
 const time=new Date(value).getTime();
 if(!Number.isFinite(time)||time<=0||localTime(time)!==value)throw Error('请填写有效的本地日期和时间');
 return time;
}
function gap(data:FormData,name='obstacle'){
 const value=get(data,name);
 if(!Object.hasOwn(obstacleLabels,value))throw Error('请选择当前情况');
 return value as Obstacle;
}
export function readPlan(data:FormData,prefix:string,lockedTitle?:string):FollowupPlan{
 const title=lockedTitle??get(data,prefix+'title'),dueAt=readTime(get(data,prefix+'dueAt'));
 const window=get(data,prefix+'windowAt'),windowAt=window?readTime(window):undefined;
 const leadMinutes=Number(get(data,prefix+'leadMinutes'));
 if(!title||title.length>240)throw Error('请写下可验收的目标，最多 240 个字');
 if(windowAt!==undefined&&windowAt>dueAt)throw Error('备选机会的结束时间不能晚于目标截止时间');
 if(!Number.isInteger(leadMinutes)||leadMinutes<0||leadMinutes>43200)throw Error('请填写 0 至 43200 的整数分钟');
 return {title,dueAt,leadMinutes,obstacle:gap(data,prefix+'obstacle'),windowAt,
  owner:get(data,prefix+'owner')||undefined,alternative:get(data,prefix+'alternative')||undefined,cost:get(data,prefix+'cost')||undefined};
}
export function readChange(kind:Exclude<ChangeKind,'plan'>,data:FormData,allowImpact=false):FollowupChange{
 const text=get(data,'text');
 if(kind!=='decide'&&!text)throw Error('请补充依据，便于之后核对');
 switch(kind){
  case 'note':{
   const source=get(data,'source'),impact=get(data,'impact');
   const note:Extract<FollowupChange,{kind:'note'}>={kind,text};
   if(source){
    if(!Object.hasOwn(noteSources,source))throw Error('请选择事实来源');
    note.source=source as keyof typeof noteSources;
   }
   if(impact){
    if(!allowImpact||(impact!=='changed'&&impact!=='conflict'&&impact!=='unknown'))throw Error('当前只能补充普通备注');
    note.impact=impact;
   }
   return note;
  }
  case 'decide':{
   const choice=get(data,'choice');
   if(choice!=='prepare'&&choice!=='wait'&&choice!=='change')throw Error('请选择下一步');
   return {kind,choice,text:text||undefined};
  }
  case 'take':{
   const person=get(data,'person');
   if(!person)throw Error('请填写已明确接手的人');
   return {kind,person,text};
  }
  case 'reconcile':{
   const result=get(data,'result');
   if(result!=='done'&&result!=='not_done')throw Error('请先核实原操作');
   return {kind,result,text};
  }
  case 'close':{
   const result=get(data,'result');
   if(result!=='missed'&&result!=='unverified')throw Error('请区分确认未达和暂未核实');
   return {kind,result,text};
  }
  case 'accept':{
   const by=get(data,'by'),occurredAt=readTime(get(data,'occurredAt'));
   if(!by)throw Error('请填写实际验收人');
   if(occurredAt>Date.now())throw Error('实际验收时间不能晚于现在');
   return {kind,text,by,occurredAt};
  }
  case 'correct':return {kind,text,obstacle:gap(data)};
  default:return {kind,text};
 }
}

function ObstacleSelect({name='obstacle',value}:{name?:string;value:Obstacle}){
 return <label>当前情况<select name={name} defaultValue={value}>{Object.entries(obstacleLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>;
}
function PlanFields({prefix,plan,initialTitle}:{prefix:string;plan?:FollowupPlan;initialTitle?:string}){
 return <div className="bf-grid">
  {plan?<strong>{plan.title}</strong>:<label>目标和验收标准<textarea name={prefix+'title'} defaultValue={initialTitle} maxLength={240} required rows={2} placeholder="例如，财务确认已接收本月报表，期间和版本正确"/></label>}
  <div className="bf-pair">
   <label>目标截止时间<input name={prefix+'dueAt'} type="datetime-local" defaultValue={plan?localTime(plan.dueAt):''} required/></label>
   <ObstacleSelect name={prefix+'obstacle'} value={plan?.obstacle??'facts'}/>
  </div>
  <details><summary>联系人、备选方案与时间预留</summary>
   <div className="bf-grid">
    <label>找谁核实（不代表接手）<input name={prefix+'owner'} maxLength={80} defaultValue={plan?.owner}/></label>
    <div className="bf-pair">
     <label>备选机会何时结束<input name={prefix+'windowAt'} type="datetime-local" defaultValue={plan?.windowAt?localTime(plan.windowAt):''}/></label>
     <label>需预留时间（分钟）<input name={prefix+'leadMinutes'} type="number" min={0} max={43200} defaultValue={plan?.leadMinutes??0}/></label>
    </div>
    <p>从较早的截止时间扣除准备、审批和核实所需的时间，得到最迟决定时间。</p>
    <label>还有什么选择<textarea name={prefix+'alternative'} maxLength={1000} defaultValue={plan?.alternative} rows={2} placeholder="例如，先请客户主管预留试跑时间"/></label>
    <label>继续等的代价<textarea name={prefix+'cost'} maxLength={1000} defaultValue={plan?.cost} rows={2} placeholder="例如，中午前未确认，今天将无法安排试跑"/></label>
   </div>
  </details>
 </div>;
}

type FormProps={save:(action:FollowupAction)=>void;cancel:()=>void;busy:boolean};
function Footer({label,error,cancel,busy}:{label:string;error:string}&Omit<FormProps,'save'>){
 return <>{error&&<p className="flow-error" role="alert">{error}</p>}<div className="bf-actions">
  <button className="primary" type="submit" disabled={busy}>{busy?'保存中…':label}</button>
  <button className="secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
 </div></>;
}
export function PlanForm({save,cancel,busy,existing,index,initialTitle}:FormProps&{existing?:OutcomeView[];index?:number;initialTitle?:string}){
 const [ids,setIds]=useState([0]),[error,setError]=useState('');
 const row=index===undefined?undefined:existing?.[index];
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  try{
   const data=new FormData(event.currentTarget);
   const plans=ids.map(id=>readPlan(data,id+'-',row?.original.title));
   const titles=[...(existing??[]).map(o=>o.original.title),...plans.map(plan=>plan.title)];
   if(!row&&new Set(titles).size!==titles.length)throw Error('目标重复了，请为不同结果分别写明验收标准');
   setError('');
   if(index!==undefined)save({kind:'update',index,change:{kind:'plan',plan:plans[0]}});
   else if(existing)save({kind:'add',plan:plans[0]});
   else save({kind:'create',plans});
  }catch(e){setError((e as Error).message);}
 };
 return <form className="bf-grid" onSubmit={submit}>
  <p>{row?'保留原目标与原期限，更新本次跟进安排。':'每项结果单独核实。确认后保留原目标，可再增加目标。'}</p>
  {ids.map((id,i)=><fieldset key={id} disabled={busy}>
   <legend>{row?'调整安排':'目标 '+((existing?.length??0)+i+1)}
    {ids.length>1&&<button className="icon-button" type="button" aria-label={'移除目标 '+(i+1)} onClick={()=>setIds(ids.filter(n=>n!==id))}><Trash2 size={15}/></button>}
   </legend>
   <PlanFields initialTitle={id===0?initialTitle:undefined} prefix={id+'-'} plan={row?{...row.plan,obstacle:row.obstacle}:undefined}/>
  </fieldset>)}
  {!existing&&ids.length<6&&<button type="button" className="text-button" disabled={busy} onClick={()=>setIds([...ids,Math.max(...ids)+1])}><Plus size={15}/>再加一个目标</button>}
  <Footer label={row?'更新安排':existing?'确认添加':'确认并开始跟进'} error={error} cancel={cancel} busy={busy}/>
 </form>;
}

const evidenceLabels={
 note:'来源、时间和实际确认的内容',decide:'原因或需要再确认的事（可选）',take:'对方确认接手的范围和回报约定',
 report:'实际交付情况和回报来源',reconcile:'核实对象、时间和凭据',accept:'验收凭据、期间和版本',correct:'哪里有误，依据是什么',close:'已确认的情况，或仍缺少的依据'
};
export function ChangeForm({kind,index,save,cancel,busy,allowImpact=false}:FormProps&{kind:Exclude<ChangeKind,'plan'>;index:number;allowImpact?:boolean}){
 const [error,setError]=useState('');
 return <form className="bf-grid" onSubmit={event=>{
  event.preventDefault();
  try{
   const change=readChange(kind,new FormData(event.currentTarget),allowImpact);setError('');save({kind:'update',index,change});
  }catch(e){setError((e as Error).message);}
 }}>
  <fieldset className="bf-grid" disabled={busy}>
   <legend>{changeLabels[kind]}</legend>
   {kind==='note'&&<>
    <div className="bf-pair">
     <label>事实来源（可选）<select name="source" defaultValue="">
      <option value="">不标注</option>{Object.entries(noteSources).map(([key,label])=><option key={key} value={key}>{label}</option>)}
     </select></label>
     {allowImpact&&<label>对当前目标的影响（可选）<select name="impact" defaultValue="">
      <option value="">只记下这条事实</option>
      {(['changed','conflict','unknown'] as const).map(key=><option value={key} key={key}>{obstacleLabels[key]}</option>)}
     </select></label>}
    </div>
    <p>{allowImpact?'标记影响后会重新核对本项目标。只记录关键事实，无需粘贴整段聊天或会议原文。':'当前只能添加普通备注。已有接手、回报或待核对的操作，请先核实。已验收或已结束的目标请用「更正结果」。'}</p>
   </>}
   {kind==='take'&&<label>已同意接手的人<input name="person" required maxLength={80}/></label>}
   {kind==='decide'&&<><label>下一步<select name="choice" defaultValue="" required>
    <option value="" disabled>请选择</option>{Object.entries(choices).map(([key,value])=><option value={key} key={key}>{value}</option>)}
   </select></label><p>只记录选择，不替你审批、改目标或通知他人。</p></>}
   {kind==='report'&&<p>可回填会议、电话或客户反馈。回报后仍需逐项验收。</p>}
   {kind==='reconcile'&&<label>已核实的状态<select name="result" required defaultValue="">
    <option value="" disabled>尚未核实请先补充事实</option>
    <option value="done">已生效，等待验收</option><option value="not_done">未执行，且没有在途影响</option>
   </select></label>}
   {kind==='close'&&<label>到期结论<select name="result" required defaultValue="">
    <option value="" disabled>请选择实际情况</option>
    <option value="missed">有依据确认未达成</option><option value="unverified">尚未核实，缺少凭据</option>
   </select></label>}
   {kind==='accept'&&<>
    <p>仅记录你已核实的本项目标，不代替正式验收或工作审批。</p>
    <div className="bf-pair"><label>实际验收人<input name="by" required maxLength={80}/></label>
    <label>实际验收时间<input name="occurredAt" type="datetime-local" required/></label></div>
   </>}
   {kind==='correct'&&<><p>更正会撤回本项回报和结论。若接手人还未回报，保留接手记录，避免重复办理。其他目标和历史不变。</p><ObstacleSelect value="returned"/></>}
   <label>{evidenceLabels[kind]}<textarea name="text" required={kind!=='decide'} maxLength={1000} rows={3}/></label>
  </fieldset>
  <Footer label={kind==='close'?'保存到期结论':'保存'+changeLabels[kind].slice(2)} error={error} cancel={cancel} busy={busy}/>
 </form>;
}
