import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

test('企业连接器置顶，Lingee 在企业列表内接入，本机 Agent 保持独立', () => {
  const settings = readFileSync('desktop/renderer/src/settings.tsx', 'utf8');
  const enterprise = readFileSync('desktop/renderer/src/enterprise-connectors.tsx', 'utf8');
  const lingee = settings.slice(settings.indexOf('function LingeeConnectorSettings('), settings.indexOf('function PreferencesPanel('));
  const panel = settings.slice(settings.indexOf('function ConnectorSettings('), settings.indexOf('function LingeeConnectorSettings('));
  assert.match(settings, /<ConnectorSettings\b[^>]*initialConnector=\{initialConnector\}/);
  assert.match(panel, /aria-label="本机 Agent">\s*<AgentsPanel\b/);
  assert.match(panel, /aria-label="应用连接器">\s*<div ref=\{enterprise\}[^>]*>\s*<EnterpriseConnectorSettings>/);
  assert.match(panel, /<EnterpriseConnectorSettings>\s*<LingeeConnectorSettings onOpenConversation=\{onOpenConversation\}\s*\/>\s*<\/EnterpriseConnectorSettings>/);
  assert.equal(panel.match(/<LingeeConnectorSettings\b/g)?.length, 1);
  assert.match(panel, /<div ref=\{mail\}[^>]*>\s*<MailConnectorSettings\b/);
  assert.match(panel, /initialConnector\s*===\s*'enterprise'\s*\?\s*enterprise\s*:\s*mail\)\.current\?\.focus\(\)/);
  assert.match(enterprise, /<h2>企业连接器<\/h2>[\s\S]*className="settings-list">\s*\{children\}/);
  assert.doesNotMatch(lingee, /<Section\b/);
  assert.match(lingee, /<AgentConnect\b[^>]*fixedDriver=\{LINGEE_SESSION_AGENT\}/);
});

test('灵基只显示一个连接器，区分已连接、近期收件、待确认和读取失败', async () => {
  const output = await build({
    stdin: {contents: "export {LingeeConnectorRow} from './desktop/renderer/src/lingee-connector';", resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, platform: 'browser', format: 'esm', write: false, jsx: 'automatic', define: {window: '{}'},
    plugins: [{name: 'shared-react', setup(builder) {
      builder.onResolve({filter: /^react($|\/)/}, args => ({path: import.meta.resolve(args.path), external: true}));
    }}],
  });
  const source = Buffer.from(output.outputFiles[0]!.contents).toString('base64');
  const {LingeeConnectorRow} = await import('data:text/javascript;base64,' + source);
  const render = (connections: object[], options: {loading?: boolean; error?: string} = {}) => {
    const html = renderToStaticMarkup(createElement(LingeeConnectorRow, {
      connections, loading: false, error: '', onOpen() {}, onRefresh() {}, ...options,
    }));
    assert.equal(html.match(/class="(?:[^"]* )?settings-row(?=[ "])/g)?.length, 1);
    assert.match(html, /Lingee CLI（灵基）/);
    return html;
  };
  const linked = {driver: 'lingee', id: 'active', name: '报表', status: 'connected', receiving: false};
  const idle = render([
    {...linked, driver: 'other'}, {...linked, status: 'expired'}, {...linked, status: 'revoked'},
  ]);
  assert.match(idle, /未连接/);
  assert.match(idle, />连接<\/button>/);
  assert.doesNotMatch(idle, /报表|查看接收方式|继续接入/);
  const connected = render([linked]);
  assert.match(connected, /已连接 · 等待接收/);
  assert.match(connected, /报表/);
  for (const label of ['查看接收方式', '刷新', '添加会话']) assert.ok(connected.includes(label));
  assert.doesNotMatch(connected, /<select\b|>连接<\/button>/);
  assert.match(render([{...linked, receiving: true}]), /已连接 · 近期有收件请求/);

  const pending = {...linked, id: 'pending', status: 'issued'};
  for (const [status, label] of Object.entries({issued: '等待在终端运行命令', candidate: '等待确认接入', confirming: '正在确认接入'})) {
    const html = render([{...pending, status}]);
    assert.ok(html.includes(label));
    assert.match(html, /继续接入/);
    assert.doesNotMatch(html, /已连接|查看接收方式/);
  }
  const multiple = render([pending, linked]);
  assert.match(multiple, /<option[^>]*value="pending"/);
  assert.match(multiple, /<option[^>]*value="active"[^>]*selected/);
  assert.match(multiple, /查看接收方式/);

  const failed = render([linked], {error: '读取失败'});
  assert.match(failed, /读取失败/);
  for (const html of [failed, render([], {loading: true})]) {
    assert.doesNotMatch(html, /已连接|未连接|查看接收方式|>连接<\/button>/);
  }
});
