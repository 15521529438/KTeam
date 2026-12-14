// Personal observations. These never mutate the work, an approval or an AIMP event.
export const obstacleLabels = {
  clear:'按计划推进', facts:'缺少事实', conflict:'说法有冲突', permission:'缺少许可',
  owner:'无人接手', manual:'需要人办理', decision:'需要取舍', offline:'工具不可用',
  unknown:'操作结果不明', returned:'成果被退回', changed:'条件已变化'
} as const;
export const noteSources={group:'群组讨论',meeting:'会议',memo:'速记',customer:'客户沟通',oral:'口头转述'} as const;
export type Obstacle = keyof typeof obstacleLabels;
export type WorkSignal = 'none'|'active'|'blocked'|'unknown'|'review'|'delivered'|'unavailable';
export interface FollowupPlan {
  title:string; // expected result and acceptance criteria
  obstacle:Obstacle;
  dueAt:number; // local timestamp in milliseconds since epoch
  leadMinutes:number;
  windowAt?:number; // earlier opportunity closes
  alternative?:string;
  cost?:string;
  owner?:string; // proposed contact only
}
export type FollowupChange =
 | {kind:'plan'; plan:FollowupPlan}
 | {kind:'note'; text:string; source?:keyof typeof noteSources; impact?:'changed'|'conflict'|'unknown'}
 | {kind:'decide'; choice:'prepare'|'wait'|'change'; text?:string}
 | {kind:'take'; person:string; text:string}
 | {kind:'report'; text:string}
 | {kind:'reconcile'; result:'not_done'|'done'; text:string}
 | {kind:'accept'; by:string; text:string; occurredAt:number}
 | {kind:'close'; result:'missed'|'unverified'; text:string}
 | {kind:'correct'; text:string; obstacle:Obstacle};
export type FollowupAction = {kind:'create'; plans:FollowupPlan[]}
 | {kind:'add';plan:FollowupPlan}
 | {kind:'stop'|'resume'}
 | {kind:'update';index:number;change:FollowupChange};
export interface FollowupWrite {
 roomId:string; messageId:string; expectedRevision:number; action:FollowupAction;
}
export interface FollowupEvent {at:number;action:FollowupAction}
export interface FollowupRecord {
 id:string; roomId:string; messageId:string; revision:number; events:FollowupEvent[];
}
export interface OutcomeView {
 allowed:FollowupChange['kind'][]; plan:FollowupPlan; original:FollowupPlan; obstacle:Obstacle;
 owner?:string; report?:string; decision?:'prepare'|'wait'|'change';
 closed?:{result:'missed'|'unverified';text:string};
 accepted?:{by:string;text:string;occurredAt:number};
 status:string; due:boolean; decideAt:number; hold:boolean; needsCheck:boolean;
 recommendation:string; alternative:string; consequence:string; question:string; preparation:string; resumeWhen:string;
}
export interface FollowupView extends FollowupRecord {
 signal:WorkSignal; stopped:boolean; outcomes:OutcomeView[];
}
export type FollowupList = {ok:true;items:FollowupView[];limited?:boolean};
export type FollowupResponse = {ok:true;item:FollowupView};
export interface FollowupDue {
 ok:true;items:{roomId:string;messageId:string;revision:number;decideAt:number}[];nextAt?:number;limited?:boolean;
}
