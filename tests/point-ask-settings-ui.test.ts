import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {build} from 'esbuild';
import {renderToStaticMarkup} from 'react-dom/server';

test('随处问快捷键紧跟通用设置中的发送消息，按实际快捷键显示选择与冲突', async () => {
  const page = readFileSync('desktop/renderer/src/settings.tsx', 'utf8');
  assert.match(page, /kind==='general'\?<>\s*<label[^>]*><span>发送消息[^\n]*<\/label>\s*<PointAskSettings\s*\/>/);
  const output = await build({
    stdin: {contents: "export {PointAskShortcutField} from './desktop/renderer/src/point-ask-settings';", resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, platform: 'browser', format: 'esm', write: false, jsx: 'automatic', define: {window: '{}'},
  });
  const source = Buffer.from(output.outputFiles[0]!.contents).toString('base64');
  const {PointAskShortcutField} = await import('data:text/javascript;base64,' + source);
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
});
