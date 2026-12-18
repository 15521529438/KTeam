/** A single regexp and a print list made of fields, record metadata and
 * punctuation. Never treat a general awk program as a stream filter. */
export function isAwkLineProjection(word:string):boolean {
  if(word.length>1024||/[\r\n]/.test(word))return false;
  const match=/^'\/(?:[\p{L}\p{N}_ .:^$|+?*-]|\\[.()+?*^$|]){1,256}\/[ \t]*\{[ \t]*print[ \t]+([^{}']+)\}[ \t]*'$/u.exec(word);
  if(!match)return false;
  let rest=match[1]!.trim(),fields=0;
  while(rest&&fields++<24){
    const part=/^(?:(?:FILENAME|FNR|NR)\b|\$\d{1,3}(?!\d)|"[-:,. _]{1,12}")[ \t]*/.exec(rest);
    if(!part)return false;
    rest=rest.slice(part[0].length);
    if(rest.startsWith(',')){
      rest=rest.slice(1).trimStart();
      if(!rest)return false;
    }
  }
  return fields>0&&!rest;
}

/** Distinguish a simple, literal awk filter from a file operand. Complex
 * programs stay on the ordinary inspection path. */
export function isLiteralAwkFilter(word: string): boolean {
  if(isAwkLineProjection(word))return true;
  if (word.startsWith("'{")) {
    // Field projections can strip spaces and print literal %s fields. No
    // expressions, calls, variables, input sources or redirected output.
    if (word.length > 1024 || !word.endsWith("}'") || /[\r\n]/.test(word)) return false;
    const statements = word.slice(2, -2).trim().replace(/;$/, '').split(';');
    const format = statements.pop()!.trim();
    return statements.length <= 16 &&
      statements.every(line => /^\s*gsub\(\s*\/ \/\s*,\s*""\s*,\s*\$\d{1,3}\s*\)\s*$/.test(line)) &&
      /^printf[ \t]+"(?:%s|[ :._,-]){1,128}"(?:[ \t]*,[ \t]*\$\d{1,3}){1,16}$/.test(format);
  }
  const pattern = /^'\/(?:\\[^\r\n]|[^/\\'\r\n])+\/(.*)'$/.exec(word);
  if (!pattern || /\b(?:getline|system)\b/.test(pattern[1]!)) return false;
  // Comparisons are allowed in selectors. An action containing a redirect,
  // a string, or a pipe is not a simple output filter.
  const selectors = pattern[1]!.replace(/\{[a-z\d_\s;=+!-]*\}/gi, '');
  return /^[a-z\d_\s=+<>!-]*$/i.test(selectors);
}
