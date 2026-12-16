import {z} from 'zod';

export const controlStepLimit=7;
export const verifiedControlResult=(label:string)=>label.slice(0,195)+'，已核对窗口变化';
export const clickLabel=(name:string)=>'点击「'+name+'」';
export type PartialControlResult={verifiedSteps:number;issue:'protocol'|'provider'};
const id=z.number().int().positive();
export const voiceControl=z.strictObject({
 id,role:z.string().min(1).max(56),label:z.string().max(160),value:z.string().max(160).optional(),
 actions:z.array(z.enum(['click','setText','scroll'])).max(3).refine(list=>new Set(list).size===list.length)
});
export type VoiceControl=z.infer<typeof voiceControl>;

// IDs exist only in the current observation. No coordinates, key sequences,
// external destinations or raw automation commands can cross this boundary.
export const controlPlan=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('answer'),text:z.string().trim().min(1).max(2000)}),
 z.strictObject({action:z.literal('click'),id}),
 z.strictObject({action:z.literal('setText'),id,text:z.string().min(1).max(500).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u).refine(value=>!!value.trim())}),
 z.strictObject({action:z.literal('scroll'),id,direction:z.enum(['up','down'])})
]);
export type ControlPlan=z.infer<typeof controlPlan>;
