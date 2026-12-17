import {z} from 'zod';

// More than ten minutes of minimum-length utterances, including the pause between them.
export const voiceSegmentLimit=1024;
const id=z.string().uuid();
export const voicePacket=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('start')}),
 z.strictObject({action:z.literal('cancel'),id}),
 z.strictObject({action:z.enum(['audio','finish']),id,sequence:z.number().int().nonnegative(),quietTail:z.literal(true).optional(),pcm:z.string().min(1).max(9000)}),
 z.strictObject({action:z.literal('transcribe'),id,audioBase64:z.string().min(60).max(1280060)}),
]);
export type VoicePacket=z.infer<typeof voicePacket>;
