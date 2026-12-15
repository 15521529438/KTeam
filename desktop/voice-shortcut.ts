export const voiceShortcuts = [
 ['OptionTap','轻按 ⌥ Option'],
 ['Control+Shift+Space','⌃⇧ 空格'],
 ['Command+Shift+Alt+Space','⇧⌥⌘ 空格'],
 ['off','关闭全局快捷键'],
] as const;

export type VoiceShortcut = typeof voiceShortcuts[number][0];

export function voiceShortcutLabel(shortcut:VoiceShortcut):string{
 return shortcut==='off'?'':voiceShortcuts.find(([key])=>key===shortcut)?.[1]??'';
}
