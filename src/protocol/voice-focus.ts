import {z} from 'zod';

// Only the trusted host can ask the desktop for a narrower view of a checked
// frame. Neither user text nor model output supplies coordinates or AX tokens.
export const voiceFocus=z.union([
 z.strictObject({ids:z.array(z.number().int().positive()).min(1).max(8).refine(a=>new Set(a).size===a.length)}),
 z.strictObject({corner:z.enum(['左上','右上','左下','右下'])})
]);
export type VoiceFocus=z.infer<typeof voiceFocus>;
