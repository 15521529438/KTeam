import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {IMessageView} from '../src/service/imessage/contract.js';

async function loadSettings() {
  const output = await build({
    stdin: {contents: "export {IMessagePanel, imessageMembers} from './desktop/renderer/src/imessage-connector';", resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, platform: 'browser', format: 'esm', write: false, jsx: 'automatic', define: {window: '{}'},
    plugins: [{name: 'shared-react', setup(builder) {
      builder.onResolve({filter: /^react($|\/)/}, args => ({path: import.meta.resolve(args.path), external: true}));
    }}],
  });
  const source = Buffer.from(output.outputFiles[0]!.contents).toString('base64');
  return import('data:text/javascript;base64,' + source);
}

const settings = loadSettings();

test('iMessage 优先展示小K助理，只列出托管成员的私聊', async () => {
  const {imessageMembers} = await settings;
  const rooms = [
    {roomId: 'direct', kind: 'direct', botId: 'bot', title: '成员', lastMessage: {text: '私聊正文'}},
    {roomId: 'group', kind: 'group', botId: 'bot'},
    {roomId: 'external', kind: 'direct', botId: 'external'},
    {roomId: 'unbound', kind: 'direct', botId: 'unbound'},
    {roomId: 'assistant', kind: 'assistant', botId: 'assistant'},
  ];
  const bots = [
    {id: 'bot', name: '成员 · KTeam 000000', binding: {kind: 'xiaok-hosted'}},
    {id: 'assistant', name: '小K助理', binding: {kind: 'xiaok-hosted'}},
    {id: 'external', name: '外部成员', binding: {kind: 'external'}},
    {id: 'unbound', name: '未绑定成员'},
  ];
  assert.deepEqual(imessageMembers(rooms, bots), [
    {roomId: 'assistant', botId: 'assistant', name: '小K助理'},
    {roomId: 'direct', botId: 'bot', name: '成员'},
  ]);
});

test('iMessage 读取与发送分别授权，只有原成员和会话都匹配时才可进入对话', async () => {
  const {IMessagePanel} = await settings;
  const members = [
    {roomId: 'first-room', botId: 'first-bot', name: '第一位助手'},
    {roomId: 'second-room', botId: 'second-bot', name: '第二位助手'},
  ];
  const view: IMessageView = {
    supported: true, phase: 'connected', revision: '00000000-0000-4000-8000-000000000001',
    scope: null, permissions: {read: false, send: false},
  };
  const scope = {roomId: 'second-room', botId: 'second-bot'};
  const render = (state = view, options: {members?: typeof members; error?: string; busy?: boolean} = {}) =>
    renderToStaticMarkup(createElement(IMessagePanel, {view: state, members, busy: false, error: '', ...options}));
  function checkSwitches(html: string, read: boolean, send: boolean, disabled = false) {
    const buttons = html.match(/<button\b[^>]*role="switch"[^>]*>/g) ?? [];
    assert.equal(buttons.length, 2);
    for (const [label, checked] of [['读取消息', read], ['发送消息', send]] as const) {
      const button: string | undefined = buttons.find(tag => tag.includes('aria-label="' + label + '"'));
      assert.ok(button, label);
      assert.ok(button.includes('aria-checked="' + checked + '"'), label);
      assert.equal(/\bdisabled\b/.test(button), disabled, label);
    }
  }

  const disconnected = render({...view, phase: 'disconnected', revision: null});
  assert.match(disconnected, /aria-label="打开完全磁盘访问权限"/);
  assert.match(disconnected, /aria-label="打开自动化"/);
  assert.doesNotMatch(disconnected, /role="switch"|去对话/);

  const initial = render();
  checkSwitches(initial, false, false);
  assert.match(initial, /class="imessage-icon" aria-hidden="true"><svg/);
  assert.doesNotMatch(initial, /<img\b/);
  assert.match(initial, /<option[^>]*selected[^>]*>第一位助手<\/option>/);
  assert.match(initial, /系统权限.*KTeam 访问「信息」.*连接时已获系统授权.*成员权限.*使用成员/);
  assert.doesNotMatch(disconnected, /已获系统授权|成员权限/);
  assert.match(initial, /开启后，只有第一位助手/);
  assert.doesNotMatch(initial, /去对话|取消授权|role="alert"/);
  checkSwitches(render(view, {busy: true}), false, false, true);
  const empty = render(view, {members: []});
  checkSwitches(empty, false, false, true);
  assert.doesNotMatch(empty, /去对话/);

  for (const permissions of [{read: true, send: false}, {read: false, send: true}, {read: true, send: true}]) {
    const connected = render({...view, scope, permissions});
    checkSwitches(connected, permissions.read, permissions.send);
    assert.match(connected, /<option[^>]*selected[^>]*>第二位助手<\/option>/);
    assert.match(connected, /仅在与第二位助手的私聊中可用.*<button[^>]*>去对话/);
  }
  const busy = render({...view, scope, permissions: {read: true, send: false}}, {busy: true});
  assert.match(busy, /<button[^>]*disabled[^>]*>去对话/);
  for (const stale of [{...scope, roomId: 'old-room'}, {...scope, botId: 'old-bot'}]) {
    const unavailable = render({...view, scope: stale, permissions: {read: true, send: false}});
    assert.match(unavailable, /已保留原授权/);
    assert.match(unavailable, /<button[^>]*>取消授权/);
    checkSwitches(unavailable, true, false, true);
    assert.doesNotMatch(unavailable, /去对话|<option[^>]*selected[^>]*>第[一二]位助手/);
  }

  const disk = render(view, {error: 'imessage_permission_required'});
  assert.match(disk, /role="alert".*「应用程序」添加.*重试.*aria-label="打开完全磁盘访问权限"/);
  const automation = render(view, {error: 'imessage_automation_required'});
  assert.match(automation, /role="alert".*展开 KTeam.*「信息」.*重试.*aria-label="打开自动化"/);
  for (const denied of [disk, automation]) {
    checkSwitches(denied, false, false, true);
    assert.match(denied, /重新检查/);
    assert.doesNotMatch(denied, /已获系统授权/);
  }
  const visible = (disconnected + initial + disk + automation).replace(/<[^>]*>/g, '');
  assert.doesNotMatch(visible, /最近会话|消息预览|\d{7,}|真机第一次使用|自动化测试/);
});
