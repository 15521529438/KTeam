const classNames = new Set([
  'streamtyped', 'NSString', 'NSMutableString', 'NSAttributedString', 'NSMutableAttributedString',
  'NSDictionary', 'NSMutableDictionary', 'NSObject', 'NSValue', 'NSNumber', 'NSArray', 'NSMutableArray',
  'NSDate', 'NSData', 'NSMutableData',
]);

/** Plain text embedded in a Messages typedstream body. Class names are ignored. */
export function messageTextFromAttributedBody(body: Uint8Array | Buffer | null | undefined): string | undefined {
  if (!body || body.length < 3 || body.length > 2_000_000) return;
  const found: string[] = [];
  for (let index = 0; index < body.length - 2; index++) {
    if (body[index] !== 0x2b) continue;
    const marker = body[index + 1];
    if (marker === undefined) continue;
    let length = 0;
    let start = index + 2;
    if (marker < 0x80) length = marker;
    else if (marker === 0x81 && body[index + 2] !== undefined) {
      length = body[index + 2]!;
      start = index + 3;
    } else if (marker === 0x82 && body[index + 2] !== undefined && body[index + 3] !== undefined) {
      length = (body[index + 2]! << 8) | body[index + 3]!;
      start = index + 4;
    } else continue;
    if (length < 1 || length > 20_000 || start + length > body.length) continue;
    const slice = body.subarray(start, start + length);
    if (slice.includes(0)) continue;
    const text = Buffer.from(slice).toString('utf8');
    if (Buffer.byteLength(text) !== length || text.includes('\uFFFD') || text.includes('\0')) continue;
    if (classNames.has(text) || /^NS[A-Z]/.test(text)) continue;
    found.push(text);
  }
  return found.sort((left, right) => right.length - left.length)[0];
}
