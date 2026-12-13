import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

test('iMessage 分别引导用户开启读取和自动化权限，忙时禁用所有入口', async () => {
  const output = await build({
    stdin: {contents: "export {IMessagePermissions, IMessageSettings} from './desktop/renderer/src/imessage-connector';", resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, platform: 'browser', format: 'esm', write: false, jsx: 'automatic', define: {window: '{}'},
    plugins: [{name: 'shared-react', setup(builder) {
      builder.onResolve({filter: /^react($|\/)/}, args => ({path: import.meta.resolve(args.path), external: true}));
    }}],
  });
  const source = Buffer.from(output.outputFiles[0]!.contents).toString('base64');
  const {IMessagePermissions, IMessageSettings} = await import('data:text/javascript;base64,' + source);
  const render = (required?: 'full-disk-access' | 'automation', busy = false) =>
    renderToStaticMarkup(createElement(IMessagePermissions, {required, busy}));
  const buttons = (html: string) => html.match(/<button\b[^>]*>/g) ?? [];

  const normal = render();
  assert.equal(buttons(normal).length, 2);
  assert.match(normal, /aria-label="打开完全磁盘访问权限".*读取本机「信息」中的会话和消息/);
  assert.match(normal, /aria-label="打开自动化".*批准后通过「信息」发送/);
  assert.doesNotMatch(normal, /role="alert"|disabled/);

  const disk = render('full-disk-access');
  assert.equal(buttons(disk).length, 1);
  assert.match(disk, /role="alert".*无法读取本机「信息」.*「应用程序」添加.*重新打开 KTeam 后重试.*aria-label="打开完全磁盘访问权限"/);
  const automation = render('automation');
  assert.equal(buttons(automation).length, 1);
  assert.match(automation, /role="alert".*允许 KTeam 控制「信息」.*展开 KTeam.*重新连接.*「允许」.*aria-label="打开自动化"/);

  for (const pane of [undefined, 'full-disk-access', 'automation'] as const) {
    const pending = buttons(render(pane, true));
    assert.equal(pending.length, pane ? 1 : 2);
    for (const button of pending) assert.match(button, /\bdisabled\b/);
  }
  const page = renderToStaticMarkup(createElement(IMessageSettings));
  assert.match(page, /每次发送前.*确认收件人和完整正文/);
  assert.doesNotMatch(page + normal + disk + automation, /真机第一次使用|自动化测试/);
});
