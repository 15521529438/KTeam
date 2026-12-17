import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {TeamStore} from './team-store.js';

export const appDigest=z.string().regex(/^[0-9a-f]{64}$/);
export const windowPreference=z.strictObject({
 recent:z.array(appDigest).max(4),brief:z.boolean(),
});
type Target={roomId:string;botId:string};
const hash=(fields:string[])=>createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const key=(t:Target)=>'voice-preference:'+hash([t.roomId,t.botId]);
export function voiceAppHint(t:Target,label:string){
 // Labels are generated from the app name and a transient ordinal, never
 // from document titles. Do not retain or carry over window identifiers.
 return hash([t.roomId,t.botId,label.replace(/ · \d+$/u,'')]);
}
export function recallWindow(store:TeamStore,t:Target){
 return windowPreference.safeParse(store.state(key(t))).data;
}
export function rememberWindow(store:TeamStore,t:Target,choice:{hint:string;brief:boolean}|null){
 if(!choice){store.setState(key(t),null);return;}
 const hint=appDigest.parse(choice.hint);
 const prior=recallWindow(store,t);
 const recent=[hint,...(prior?.recent??[]).filter(v=>v!==hint)].slice(0,4);
 store.setState(key(t),windowPreference.parse({recent,brief:choice.brief}));
}
