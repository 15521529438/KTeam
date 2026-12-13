import {isAbsolute,normalize,resolve} from 'node:path';
import {approvalActions,type ApprovalAction,type ApprovalRule,type ApprovalSettings} from '../protocol/approval-settings.js';
import {KTeamError,fields,record} from '../errors.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {computerUseTool,computerWindowApplication,computerWindowTarget} from './tool-approval-policy.js';

const invalid=():never=>{throw new KTeamError('approval_settings_invalid');};
const toolNamePattern=/^[a-zA-Z][\w.-]{0,159}$/;

export function parseApprovalSettings(value:unknown):ApprovalSettings{
 const input=record(value);fields(input,['mode','rules']);
 const {mode,rules}=input;
 if((mode!=='auto-review'&&mode!=='run-all')||!Array.isArray(rules)||rules.length>40)return invalid();
 const ids=new Set<string>();
 const parsed=rules.map((entry):ApprovalRule=>{
  const rule=record(entry);fields(rule,['id','decision','action','target']);
  const {id,decision,action,target}=rule;
  if(typeof id!=='string'||!/^[-\w]{1,80}$/.test(id)||ids.has(id)||
   (decision!=='ask'&&decision!=='allow')||typeof action!=='string'||!Object.hasOwn(approvalActions,action)||
   typeof target!=='string'||target.length>1000||/[\r\n\x00-\x1f\x7f]/.test(target))return invalid();
  const selected=action as ApprovalAction,term=target.trim();
  if((selected==='file'&&term&&!isAbsolute(term))||
     selected==='tool'&&!toolNamePattern.test(term)||
     decision==='allow'&&!term)return invalid();
  ids.add(id);
  return {id,decision,action:selected,target:selected==='file'&&term?normalize(term):term};
 });
 if(parsed.filter(rule=>rule.decision==='ask').length>20||parsed.filter(rule=>rule.decision==='allow').length>20)return invalid();
 return {mode,rules:parsed};
}

function matchesTool(action:ApprovalAction,name:string,target:string){
 switch(action){
 case 'terminal':return name==='bash';
 case 'file':return name==='write'||name==='edit';
 case 'computer':return name===computerUseTool;
 case 'message':return name==='send_mail'||name==='send_connected_mail'||name==='send_imessage';
 case 'tool':return name===target;
 }
}

export function mightAskForTool(settings:ApprovalSettings,name:string){
 return settings.mode==='auto-review'&&settings.rules.some(rule=>rule.decision==='ask'&&matchesTool(rule.action,name,rule.target));
}

export function matchApprovalRule(settings:ApprovalSettings,name:string,args:Record<string,unknown>,cwd:string){
 if(settings.mode!=='auto-review')return;
 let allowed:ApprovalRule|undefined;
 for(const rule of settings.rules){
  const {action,target}=rule;
  if(!matchesTool(action,name,target))continue;
  const matches=()=>{
   if(!target)return true;
   switch(action){
   case 'terminal':return typeof args.command==='string'&&args.command.trim()===target;
   case 'file':{
    if(typeof args.file_path!=='string')return false;
    const path=resolve(cwd,args.file_path),physical=canonicalFile(path),anchor=canonicalFile(target);
    if(rule.decision==='allow')return anchor===target&&physical===path&&insideDirectory(target,path);
    return insideDirectory(target,path)||!!physical&&!!anchor&&insideDirectory(anchor,physical);
   }
   case 'message':{const address=typeof args.recipient==='string'?args.recipient:typeof args.to==='string'?args.to:undefined;return typeof address==='string'&&address.trim().toLowerCase()===target.toLowerCase();}
   case 'computer':{
    const window=computerWindowTarget(args,cwd),application=window&&computerWindowApplication(window.pid);
    const expected=target.toLowerCase();
    return !!application&&(application.name?.toLowerCase()===expected||application.bundleId?.toLowerCase()===expected);
   }
   case 'tool':return true;
   }
  };
  if(!matches())continue;
  if(rule.decision==='ask')return rule;
  allowed??=rule;
 }
 return allowed;
}
