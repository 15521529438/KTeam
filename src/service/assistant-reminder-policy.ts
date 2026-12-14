import {createHash} from 'node:crypto';

export type ReminderIdentity={audience:string;instance:string;action:string;round:string;window:string};
export type ReminderFact='active'|'fulfilled'|'withdrawn'|'replaced'|'uncertain';
export type ReminderInput={
 origin:'requested'|'automatic';allowed:boolean;due:boolean;handled?:boolean;snoozed?:boolean;
 delivery?:'sent'|'attempted'|'unconfirmed'|'unsent';fact?:ReminderFact;conflict?:boolean;atRisk?:boolean;
};
export type ReminderDecision={action:'send'|'verify'|'skip'|'reconcile';reason:string};

export function reminderKey({audience,instance,action,round,window}:ReminderIdentity){
 return createHash('sha256').update(JSON.stringify([audience,instance,action,round,window])).digest('hex');
}

export function decideReminder(input:ReminderInput):ReminderDecision{
 if(!input.allowed)return {action:'skip',reason:'no_access'};
 if(input.delivery==='attempted'||input.delivery==='unconfirmed')return {action:'reconcile',reason:'receipt_pending'};
 if(input.delivery==='sent')return {action:'skip',reason:'delivered'};
 if(input.handled||input.snoozed||!input.due)return {action:'skip',reason:input.handled?'handled':input.snoozed?'snoozed':'outside_window'};
 if(input.origin==='requested')return {action:'send',reason:'requested_check'};
 if(input.fact==='fulfilled'||input.fact==='withdrawn'||input.fact==='replaced')return {action:'skip',reason:input.fact};
 if(input.conflict||input.fact==='uncertain')return {action:input.atRisk?'verify':'skip',reason:input.conflict?'conflict':'unknown'};
 return {action:'send',reason:'outstanding'};
}

// Only the source adapter supplies facts. Text matches are hints, never completion proofs.
export type ReminderEvidence={
 for:ReminderIdentity;revision:string;checkedAt:number;validUntil:number;scope:'instance'|'partial'|'missing';
 fact:ReminderFact;
};
export function currentFact(identity:ReminderIdentity,evidence:ReminderEvidence|undefined,revision:string,now:number):ReminderFact{
 if(!evidence||!revision||evidence.revision!==revision||!Number.isFinite(evidence.checkedAt)||evidence.checkedAt>now||!(now<evidence.validUntil)||
  evidence.scope!=='instance'||reminderKey(evidence.for)!==reminderKey(identity))return 'uncertain';
 return evidence.fact;
}

export function reminderMode(){
 const mode=process.env.KTEAM_REMINDER_MODE;
 return mode==='legacy'||mode==='shadow'?mode:'enabled';
}
