export type DailyAttentionState={handled:boolean;revision:number};
export type DailyAttentionAction={messageId:string;itemId:string;handled:boolean;expectedRevision:number};
export type DailyCardAgendaItem={id:string;start:string;end?:string;title:string;detail?:string;conflict:boolean};
export type DailyCardAttentionItem={id:string;label:string;title:string;detail:string;next:string[];urgent:boolean;state:DailyAttentionState};
export type DailyBriefSurface={
 title:string;
 agenda:DailyCardAgendaItem[];
 attention:DailyCardAttentionItem[];
 notes:{label:string;title:string}[];
 coverage:string[];
};

/** A validated A2UI surface attached to a published assistant message. */
export type AssistantDailyCard={
 artifactId:string;
 content:string;
 kind?:'schedule-change'|'meeting-invitation';
 calendarCheckDraft?:string;
 confirmMeetingDate?:boolean;
 showOriginal?:boolean;
 brief?:DailyBriefSurface;
};