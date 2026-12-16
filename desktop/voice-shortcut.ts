export const inputSourceHint='如与切换输入法冲突，请在系统设置 → 键盘 → 键盘快捷键 → 输入法中调整。';

export const voiceShortcuts = [
 ['OptionTap','轻按 ⌥ Option'],
 ['Control+Shift+Space','⌃⇧ 空格'],
 ['Command+Shift+Alt+Space','⇧⌥⌘ 空格'],
 ['Control+Space','⌃ 空格（Ctrl + Space）'],
 ['OptionTapOrControlSpace','轻按 ⌥ Option 或 ⌃ 空格'],
 ['off','关闭全局快捷键'],
] as const;

export type VoiceShortcut = typeof voiceShortcuts[number][0];

export function voiceShortcutLabel(shortcut:VoiceShortcut):string{
 return shortcut==='off'?'':voiceShortcuts.find(([key])=>key===shortcut)?.[1]??'';
}

// A preset names independent accelerators, never a three-key chord.
export function shortcutKeys(shortcut:string):string[]{
 if(shortcut==='off')return [];
 if(shortcut==='OptionTapOrControlSpace')return ['OptionTap','Control+Space'];
 return [shortcut];
}
