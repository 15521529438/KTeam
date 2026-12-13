import { groupMessageImpulses, type ActivityCue } from "../../src/protocol/group-activity";

export const touchTiming = { down: 90, up: 210, blink: 160, scale: 0.97 } as const;

// A full cycle includes a pause between gestures. Never infer a job from a tap.
export const workMotion: Partial<Record<ActivityCue, { y: number; tilt: number; scale: number; duration: number }>> = {
  "file-read": { y: 1.6, tilt: 5, scale: 1, duration: 2850 },
  "file-write": { y: 1.6, tilt: 7, scale: 1, duration: 2300 },
  command: { y: 1.6, tilt: 0, scale: 0.95, duration: 2050 },
  "web-search": { y: -2, tilt: -7, scale: 1.03, duration: 3200 },
  "web-fetch": { y: 1.7, tilt: 4, scale: 1, duration: 2750 },
  model: { y: -2, tilt: -4, scale: 1.03, duration: 3500 },
  busy: { y: -1.6, tilt: 4, scale: 1.025, duration: 3050 },
  group: { y: -2, tilt: -8, scale: 1.05, duration: 660 },
};

export function animatedMembers(visible: readonly { id: string; cue: ActivityCue }[], motion: boolean) {
  const active = new Set<string>();
  if (!motion) return active;
  const speaker = visible.find(member => member.cue === "group");
  if (speaker) active.add(speaker.id);
  for (const { id, cue } of visible) {
    if (active.size === 2) break;
    if (workMotion[cue]) active.add(id);
  }
  return active;
}

// A resumed rail takes the latest sequence as its baseline. History loads and repeated
// snapshots must neither replay a message nor rescan the entire transcript.
export function latestSpeaker(
  cursor: { previous?: number; seen: Set<string> }, roomId: string, members: ReadonlySet<string>,
  messages: Parameters<typeof groupMessageImpulses>[2], live: boolean, now: number,
) {
  if (!live) { cursor.previous = undefined; return; }
  const after = cursor.previous;
  const sequence = messages.at(-1)?.roomSequence ?? 0;
  if (after !== undefined && sequence <= after) return;
  cursor.previous = sequence;
  let start = messages.length;
  if (after === undefined) start = 0;
  else while (start && messages[start - 1]!.roomSequence > after) start--;
  const recent = start ? messages.slice(start) : messages;
  return groupMessageImpulses(roomId, members, recent, after ?? sequence, now, cursor.seen, after !== undefined).at(-1);
}

// Split only the bundled 100-unit artwork, retaining its original clipping paths in both layers.
export function eyeLayers(xml: string) {
  const eyes = /<path class="av-eye-(?:left|right)"[^>]*\/>/g;
  const paths = xml.match(eyes);
  if (paths?.length !== 2 || !xml.includes('viewBox="0 0 100 100"') ||
      !["shell", "mask", "clip", "eye-left", "eye-right"].every(name => xml.includes(`class="av-${name}"`))) return;
  const ys = paths.flatMap(path => [...path.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(match => Number(match[1])));
  if (!ys.length || ys.some(y => !Number.isFinite(y) || y < 0 || y > 100)) return;
  return {
    body: xml.replace(eyes, ""),
    eyes: xml.replace(/<path (?!class="av-(?:clip|eye-left|eye-right)")[^>]*\/>/g, ""),
    centerY: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
}
