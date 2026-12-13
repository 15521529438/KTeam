import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

test('企业连接器置顶，Lingee 在企业列表内接入，本机 Agent 保持独立', () => {
  const settings = readFileSync('desktop/renderer/src/settings.tsx', 'utf8');
  const enterprise = readFileSync('desktop/renderer/src/enterprise-connectors.tsx', 'utf8');
  const start = settings.indexOf('function LingeeConnectorSettings(');
  const panel = settings.slice(settings.indexOf('function ConnectorSettings('), start);
  const lingee = settings.slice(start, settings.indexOf('\nfunction ', start));
  assert.match(settings, /<ConnectorSettings\b[^>]*initialConnector=\{initialConnector\}/);
  assert.match(panel, /aria-label="本机 Agent">\s*<AgentsPanel\b/);
  assert.match(panel, /aria-label="应用连接器">\s*<div ref=\{enterprise\}[^>]*>\s*<EnterpriseConnectorSettings>/);
  assert.match(panel, /<EnterpriseConnectorSettings>\s*<LingeeConnectorSettings onOpenConversation=\{onOpenConversation\}\s*\/>\s*<\/EnterpriseConnectorSettings>/);
  assert.equal(panel.match(/<LingeeConnectorSettings\b/g)?.length, 1);
  assert.match(panel, /<div ref=\{mail\}[^>]*>\s*<MailConnectorSettings\b/);
  assert.match(panel, /initialConnector\s*===\s*'enterprise'\s*\?\s*enterprise\s*:\s*mail\)\.current\?\.focus\(\)/);
  assert.match(enterprise, /<h2>企业连接器<\/h2>[\s\S]*className="settings-list">\s*\{children\}/);
  assert.match(lingee, /className="settings-row"[^>]*>\s*<(?:div|span)>\s*<strong>Lingee CLI/);
  assert.doesNotMatch(lingee, /<Section\b/);
  assert.match(lingee, /<AgentConnect\b[^>]*fixedDriver=\{LINGEE_SESSION_AGENT\}/);
});
