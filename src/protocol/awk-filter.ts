/** Distinguish a simple, literal awk filter from a file operand. Complex
 * programs stay on the ordinary inspection path. */
export function isLiteralAwkFilter(word: string): boolean {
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
