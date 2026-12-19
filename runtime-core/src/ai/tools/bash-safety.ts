import { scanShell } from '../../../../src/service/shell-words.js';

export type BashRiskLevel = 'safe' | 'warn' | 'block';

export interface BashRiskResult {
  level: BashRiskLevel;
  reason?: string;
}

// The driver name can be a source filename. Only exempt complete literal
// reads, with optional stdin filters, from the driver-specific check.
function driverSourceRead(command: string): boolean {
  if (process.platform === 'win32') return false;
  const stages: { filter: boolean; words: string[] }[] = [{ filter: false, words: [] }];
  for (const token of scanShell(command)) {
    if (token.kind === 'word') {
      if (token.refs.length || token.subs.length || token.statusRef || token.unquotedGlob) return false;
      stages.at(-1)!.words.push(token.value);
    } else {
      if (token.value !== '&&' && token.value !== '|') return false;
      stages.push({ filter: token.value === '|', words: [] });
    }
  }
  return stages.every(({ filter, words }, index) => {
    const [name, ...args] = words;
    if (index === 0 && name === 'cd') {
      return stages[1]?.filter === false && args.length === 1 && !!args[0] && !/^[-~]|cua-driver/i.test(args[0]);
    }
    if (!filter) {
      const file = args.pop();
      if (!file || /^[-~]/.test(file) || !/(?:^|\/)cua-driver\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file)) return false;
    }
    const [first = '', second = ''] = args;
    switch (name) {
      case 'wc': return !args.length || args.length === 1 && /^-[lcwm]+$/.test(first);
      case 'grep': return args.length === 1 && !first.startsWith('-') ||
        args.length === 2 && /^-[ciEFnovx]+$/.test(first) && !second.startsWith('-');
      case 'cut': return filter && args.length === 1 && /^-[cf][1-9]\d{0,4}(-\d{0,5})?$/.test(first);
      case '/usr/bin/head': // Fixed executable used by the read-only dispatcher.
      case 'head':
      case 'tail': return !args.length || args.length === 1 && /^-[1-9]\d{0,3}$/.test(first) ||
        args.length === 2 && /^-[cn]$/.test(first) && /^[1-9]\d{0,4}$/.test(second);
      case 'cat': return !filter && !args.length;
      default: return false;
    }
  });
}

export function isCuaDriverShellFallback(command: string): boolean {
  if (!/(^|[\s;&|/\\'"])cua-driver(?=$|[\s;&|/\\.'"<>()])/i.test(command)) return false;
  try { return !driverSourceRead(command); } catch { return true; }
}

const BLOCK_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(^|[\s;&|])screencapture(?:\s|$)/i, reason: 'screen capture must use kteam_computer_use, not shell fallback' },
  { pattern: /(^|[\s;&|])cliclick(?:\s|$)/i, reason: 'desktop control must use kteam_computer_use, not shell fallback' },
  { pattern: /\bCuaDriver(?:\.app)?\b/i, reason: 'CUA driver must be managed by KTeam Computer Use, not shell fallback' },
  { pattern: /\bcom\.trycua\.driver\b/i, reason: 'CUA driver must be managed by KTeam Computer Use, not shell fallback' },
  { pattern: /\bosascript\b[\s\S]*(?:System Events|AXUIElement|keystroke|key code|click|window|screen|screenshot|capture)/i, reason: 'desktop automation must use kteam_computer_use, not shell fallback' },
  { pattern: /rm\s+-[^\s]*r[^\s]*f[^\s]*\s+\/\s*$/, reason: 'rm -rf /' },
  { pattern: /rm\s+-[^\s]*r[^\s]*f[^\s]*\s+~\s*$/, reason: 'rm -rf ~' },
  { pattern: /\bmkfs\b/, reason: 'filesystem format' },
  { pattern: /\bdd\s+if=/, reason: 'dd raw disk write' },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/, reason: 'fork bomb' },
  { pattern: />\s*\/dev\/[sh]d[a-z]/, reason: 'raw device write' },
  { pattern: /chmod\s+-R\s+777\s+\/\s*$/, reason: 'chmod 777 /' },
  { pattern: /\b(curl|wget)\s+[^\|]*\|\s*(sh|bash|zsh)\b/, reason: 'remote code execution via pipe' },
  { pattern: /\b(base64|openssl)\s+[^\|]*(-d|--decode|-D|dec)\b[^\|]*\|\s*(sh|bash|zsh)\b/, reason: 'encoded payload piped to shell' },
];

const WARN_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bsudo\b/, reason: 'sudo requests elevated privileges in the local terminal' },
  { pattern: /rm\s+-[^\s]*r[^\s]*f/, reason: 'recursive force delete' },
  { pattern: /\bRemove-Item\b[\s\S]*(?:-Recurse|-r\b)[\s\S]*(?:-Force|-f\b)/i, reason: 'PowerShell recursive force delete' },
  { pattern: /\bRemove-Item\b[\s\S]*(?:-Force|-f\b)[\s\S]*(?:-Recurse|-r\b)/i, reason: 'PowerShell recursive force delete' },
  { pattern: /(^|[\s;&|])(?:rmdir|rd)\s+[\s\S]*\/s\b/i, reason: 'Windows recursive directory delete' },
  { pattern: /(^|[\s;&|])(?:del|erase)\s+[\s\S]*\/s\b/i, reason: 'Windows recursive file delete' },
  { pattern: /git\s+reset\s+--hard/, reason: 'git reset --hard' },
  { pattern: /git\s+push\s+[^\n]*--force/, reason: 'git push --force' },
  { pattern: /git\s+push\s+[^\n]*-f\b/, reason: 'git push -f' },
  { pattern: /git\s+clean\s+-[^\s]*f/, reason: 'git clean -f' },
  { pattern: /\bDROP\s+(TABLE|DATABASE)\b/i, reason: 'DROP TABLE/DATABASE' },
  { pattern: /\bkill\s+-9\b/, reason: 'kill -9' },
  { pattern: /\bkillall\b/, reason: 'killall (may trigger sudo on macOS)' },
  { pattern: /(^|[\s;&|])find\s+[\s\S]*\s-delete(?:\s|$)/, reason: 'find -delete removes files irreversibly' },
  { pattern: /(^|[\s;&|])find\s+[\s\S]*\s-exec(?:dir)?\s+rm(?:\s|$)/, reason: 'find -exec rm removes matched files' },
  { pattern: /(^|[\s;&|])xargs(?:\s+[^\s;&|]+)*\s+(?:rm|shred)(?:\s|$)/, reason: 'xargs with destructive command' },
  { pattern: /(^|[\s;&|])truncate\b[\s\S]*(?:\s-s\s*0\b|\s--size(?:=|\s+)0\b)/, reason: 'truncate zeroes file content' },
  { pattern: /(^|[\s;&|])shred(?:\s|$)/, reason: 'shred irreversibly destroys files' },
  { pattern: /(^|[\s;&|])unlink(?:\s|$)/, reason: 'unlink removes files' },
  { pattern: /(^|[\s;&|])pkill(?:\s|$)/, reason: 'pkill kills processes by pattern' },
  { pattern: /(^|[\s;&|])systemctl\s+(?:stop|restart)\b/i, reason: 'systemctl service control' },
  { pattern: /(^|[\s;&|])service\s+\S+\s+(?:stop|restart)\b/i, reason: 'service control' },
  { pattern: /chmod\s+[^\s]*-R/, reason: 'recursive chmod' },
  { pattern: /chown\s+[^\s]*-R/, reason: 'recursive chown' },
  { pattern: /\b(python[23]?|ruby|perl|node)\s+(-[ce]|--eval)\b/, reason: 'interpreter eval may execute system commands' },
  { pattern: /\|\s*(python[23]?|ruby|perl|node)\b/, reason: 'pipe to interpreter' },
  { pattern: /(?:^|[;&|]\s*)eval\b/, reason: 'eval executes dynamically constructed commands' },
  { pattern: /\|\s*(sh|bash|zsh)\s*$/, reason: 'pipe to shell interpreter' },
];

const AUTO_PROMPT_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /rm\s+-[^\s]*r[^\s]*f/, reason: 'recursive force delete' },
  { pattern: /\bRemove-Item\b[\s\S]*(?:-Recurse|-r\b)[\s\S]*(?:-Force|-f\b)/i, reason: 'PowerShell recursive force delete' },
  { pattern: /\bRemove-Item\b[\s\S]*(?:-Force|-f\b)[\s\S]*(?:-Recurse|-r\b)/i, reason: 'PowerShell recursive force delete' },
  { pattern: /(^|[\s;&|])(?:rmdir|rd)\s+[\s\S]*\/s\b/i, reason: 'Windows recursive directory delete' },
  { pattern: /(^|[\s;&|])(?:del|erase)\s+[\s\S]*\/s\b/i, reason: 'Windows recursive file delete' },
  { pattern: /git\s+reset\s+--hard/, reason: 'git reset --hard' },
  { pattern: /git\s+push\s+[^\n]*--force/, reason: 'git push --force' },
  { pattern: /git\s+push\s+[^\n]*-f\b/, reason: 'git push -f' },
  { pattern: /git\s+clean\s+-[^\s]*f/, reason: 'git clean -f' },
  { pattern: /\bDROP\s+(TABLE|DATABASE)\b/i, reason: 'DROP TABLE/DATABASE' },
];

export function classifyBashCommand(command: string): BashRiskResult {
  const trimmed = command.trim();
  if (isCuaDriverShellFallback(trimmed)) {
    return { level: 'block', reason: 'CUA driver must be managed by KTeam Computer Use, not shell fallback' };
  }

  for (const { pattern, reason } of BLOCK_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { level: 'block', reason };
    }
  }

  for (const { pattern, reason } of WARN_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { level: 'warn', reason };
    }
  }

  return { level: 'safe' };
}

export function requiresAutoPromptForBashCommand(command: string): BashRiskResult | null {
  const trimmed = command.trim();

  for (const { pattern, reason } of AUTO_PROMPT_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { level: 'warn', reason };
    }
  }

  return null;
}
