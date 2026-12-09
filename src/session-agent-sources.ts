export const LINGEE_SESSION_AGENT='lingee';

/** These sources connect from an existing session with access to the local KTeam CLI. */
export const SESSION_AGENT_SOURCES=[
 {id:LINGEE_SESSION_AGENT,label:'Lingee（灵基）'},
 {id:'workbuddy',label:'WorkBuddy'},
 {id:'doubao-work',label:'豆包工作'},
 {id:'qwen-work',label:'千问办公'},
 {id:'other',label:'其他 Agent'},
] as const;

export function isSessionAgentSource(value:unknown){
 return SESSION_AGENT_SOURCES.some(source=>source.id===value);
}

export function sessionAgentLabel(value:string){
 return SESSION_AGENT_SOURCES.find(source=>source.id===value)?.label??value;
}
