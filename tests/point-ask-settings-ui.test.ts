import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {build} from 'esbuild';
import {renderToStaticMarkup} from 'react-dom/server';

test('随处问快捷键紧跟通用设置中的发送消息，按实际快捷键显示选择与冲突', async () => {
  const page = readFileSync('desktop/renderer/src/settings.tsx', 'utf8');
  assert.match(page, /kind==='general'\?<>\s*<label[^>]*><span>发送消息[^\n]*<\/label>\s*<PointAskSettings\s*\/>/);
  const output = await build({
    stdin: {contents: "export {PointAskShortcutField, PointAskPermissions, VoiceShortcutField} from './desktop/renderer/src/point-ask-settings';", resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, platform: 'browser', format: 'esm', write: false, jsx: 'automatic', define: {window: '{}'},
    plugins: [{name: 'shared-react', setup(builder) {
      builder.onResolve({filter: /^react($|\/)/}, args => ({path: import.meta.resolve(args.path), external: true}));
    }}],
  });
  const source = Buffer.from(output.outputFiles[0]!.contents).toString('base64');
  const {PointAskShortcutField, PointAskPermissions, VoiceShortcutField} = await import('data:text/javascript;base64,' + source);
  const render = (settings?: object, busy = false, error = '') => renderToStaticMarkup(PointAskShortcutField({settings, busy, error}));
  const settings = {supported: true, shortcut: 'Alt+Space', revision: 4};
  assert.equal(render({...settings, supported: false}), '');
  const html = render(settings);
  assert.match(html, /随处问快捷键.*默认沿用小K助理的会话/);
  assert.match(html, /value="Command\+Shift\+Space">⇧⌘ 空格/);
  assert.match(html, /value="Alt\+Space" selected="">⌥ 空格/);
  assert.match(html, /value="off">关闭全局快捷键/);
  assert.doesNotMatch(html, /disabled|role="alert"/);
  assert.match(render({...settings, conflict: true}), /role="alert".*已被占用.*保留当前设置/);
  assert.match(render({...settings, shortcut: 'off', conflict: true}, true), /value="off" selected="".*<button[^>]*disabled[^>]*>保留当前设置/);
  assert.match(render(settings, true), /<select[^>]*disabled/);
  assert.match(render(undefined, true), /disabled.*正在读取/);
  assert.match(render(undefined, false, '读取失败'), /role="alert".*读取失败.*重新读取/);
  assert.match(render(settings, false, '保存失败'), /value="Alt\+Space" selected="".*role="alert".*保存失败/);
  const voice = (shortcut: string, conflict = false, busy = false) => renderToStaticMarkup(
    VoiceShortcutField({settings: {shortcut, conflict, revision: 3}, busy, error: ''}));
  const tap = voice('OptionTap');
  assert.match(tap, /单独按下左或右 Option，松开时触发，组合键不触发/);
  assert.match(tap, /再次轻按可收起空白语音条或打断当前一轮/);
  assert.match(tap, /value="OptionTap" selected="">轻按 ⌥ Option/);
  assert.match(voice('Control+Space'), /value="Control\+Space" selected="">⌃ 空格（Ctrl \+ Space）/);
  const both = voice('OptionTapOrControlSpace');
  assert.match(both, /value="OptionTapOrControlSpace" selected="">轻按 ⌥ Option 或 ⌃ 空格/);
  assert.match(both, /单独按下左或右 Option.*切换输入法/);
  assert.doesNotMatch(tap, /如与切换输入法冲突/);
  const primary = voice('Command+Shift+Alt+Space');
  for (const hint of [primary, tap, both]) {
    assert.match(hint, /语音协作快捷键.*唤起后自动开启麦克风.*操作模式.*按需将当前窗口画面发给模型/);
    assert.doesNotMatch(hint, /不会自动开麦/);
  }
  assert.match(primary, /value="Command\+Shift\+Alt\+Space" selected="">⇧⌥⌘ 空格/);
  assert.doesNotMatch(primary, /disabled|role="alert"/);
  assert.match(voice('Control+Shift+Space', true), /selected="">⌃⇧ 空格.*不可用.*保留当前设置/);
  assert.match(voice('off', true, true), /disabled.*value="off" selected="".*<button[^>]*disabled/);
  const permissionRows = (accessibility: string, screen: string, opening?: string) => renderToStaticMarkup(
    PointAskPermissions({permissions: {accessibility, 'screen-recording': screen}, opening}));
  const first = permissionRows('denied', 'not-determined');
  assert.match(first, /辅助功能.*点选文字.*未允许.*设置随处问的辅助功能权限/);
  assert.match(first, /屏幕录制.*框选截图与本机文字识别.*设置随处问的屏幕录制权限/);
  const pending = permissionRows('granted', 'unknown', 'screen-recording');
  assert.doesNotMatch(pending, /设置随处问的辅助功能权限/);
  assert.match(pending, /已允许.*状态未知.*disabled.*打开中/);
  const locked = permissionRows('restricted', 'granted');
  assert.match(locked, /系统限制.*已允许/);
  assert.doesNotMatch(locked, /<button/);
});
