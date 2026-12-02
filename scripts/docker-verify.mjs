#!/usr/bin/env node
// Smoke check for the Docker-backed upstream services. Verifies both services
// answer on the loopback ports from docker/.env, that the KTeam handshake
// capabilities are present, and that a wrong mutation token is rejected.
import {readFileSync, existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const envFile = join(root, 'docker', '.env');
if (!existsSync(envFile)) throw new Error('docker/.env is missing; run node scripts/docker-setup.mjs');
const env = Object.fromEntries(readFileSync(envFile, 'utf8').split(/\r?\n/)
  .map(line => /^([A-Z0-9_]+)=(.*)$/.exec(line)).filter(Boolean).map(match => [match[1], match[2]]));

const brokerUrl = `http://127.0.0.1:${env.KTEAM_BROKER_PORT || 8801}`;
const kswarmUrl = `http://127.0.0.1:${env.KTEAM_KSWARM_PORT || 8802}`;
const brokerToken = env.KTEAM_BROKER_TOKEN;
const kswarmToken = env.KTEAM_KSWARM_TOKEN;
const deadline = Date.now() + 30_000;

const request = async (url, headers = {}) => {
  const response = await fetch(url, {signal: AbortSignal.timeout(5_000), headers});
  let body;
  try { body = await response.json(); } catch { body = null; }
  return {status: response.status, body};
};
const waitFor = async (label, check) => {
  let last;
  while (Date.now() < deadline) {
    try { last = await check(); if (last) return last; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(label + ' not ready: ' + (last instanceof Error ? last.message : JSON.stringify(last)));
};
const fail = message => { throw new Error(message); };

const brokerHealth = await waitFor('broker', async () => (await request(brokerUrl + '/health')).status === 200);
// A restarting kswarm may answer /health while it is still recovering durable
// state or reconnecting to the broker, so wait for the actual ready signal.
const kswarmHealth = await waitFor('kswarm', async () => {
  const {status, body} = await request(kswarmUrl + '/health');
  return status === 200 && body?.ok === true && body?.brokerConnected === true ? {status, body} : null;
});

const protocol = await request(brokerUrl + '/rooms/workspace-protocol', {'x-intent-broker-room-token': brokerToken});
if (protocol.status !== 200) fail('broker workspace-protocol rejected the configured token: ' + protocol.status);
for (const capability of ['bot-private-messages', 'conversation-context', 'message-revision-cas']) {
  if (!protocol.body?.capabilities?.includes(capability)) fail('broker is missing capability ' + capability);
}
const rejectedBroker = await request(brokerUrl + '/rooms/workspace-protocol', {'x-intent-broker-room-token': 'wrong-token'});
if (rejectedBroker.status !== 401) fail('broker accepted a wrong room token: ' + rejectedBroker.status);

const kswarmProbe = await request(kswarmUrl + '/projects/kteam-owner-check/activity-identity', {'x-kswarm-mutation-token': kswarmToken});
if ([401, 403].includes(kswarmProbe.status)) fail('kswarm rejected the configured token: ' + kswarmProbe.status);
const rejectedKswarm = await request(kswarmUrl + '/projects/kteam-owner-check/activity-identity', {'x-kswarm-mutation-token': 'wrong-token'});
if (![401, 403].includes(rejectedKswarm.status)) fail('kswarm accepted a wrong mutation token: ' + rejectedKswarm.status);

console.log(JSON.stringify({
  ok: true,
  broker: {url: brokerUrl, capabilities: protocol.body.capabilities.length},
  kswarm: {url: kswarmUrl, ok: kswarmHealth.body?.ok === true, brokerConnected: kswarmHealth.body?.brokerConnected === true},
  rejectedWrongTokens: true,
}, null, 2));
