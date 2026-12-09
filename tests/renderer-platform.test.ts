import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {clientPlatform,speechSupported} from '../desktop/renderer/src/platform.js';
import {SESSION_AGENT_SOURCES} from '../src/session-agent-sources.js';

const windows={userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) KTeam/0.4.0 Chrome/140 Electron/42.11.16 Safari/537.36',platform:'Win32'};
const mac={userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) KTeam/0.4.0 Chrome/140 Electron/42.11.16 Safari/537.36',platform:'MacIntel'};

test('speech (message read-aloud) is offered on macOS and hidden on Windows',()=>{
 assert.equal(clientPlatform(windows),'windows');assert.equal(speechSupported(windows),false);
 assert.equal(clientPlatform({userAgentData:{platform:'Windows'}}),'windows');
 assert.equal(clientPlatform(mac),'mac');assert.equal(speechSupported(mac),true);
 assert.equal(clientPlatform({}),'other');
});

test('read-aloud menu item and the voice settings speech block are gated by speechSupported',()=>{
 const components=readFileSync('desktop/renderer/src/components.tsx','utf8'),voice=readFileSync('desktop/renderer/src/integration-settings.tsx','utf8');
 assert.match(components,/\{speechSupported\(\)&&<button role="menuitem"[^}]*'stopSpeech':'speak'/);
 assert.match(voice,/const speech=speechSupported\(\)/);assert.match(voice,/\{speech&&<><h3>消息朗读<\/h3>/);
 assert.match(voice,/if\(!speech\)return;void api\.voiceOptions\(\)/);
 // Voice input (Whisper-compatible endpoint) stays available everywhere.
 assert.match(voice,/<\/>\}<h3>语音输入<\/h3>/);
});

test('credential storage copy names both system stores',()=>{
 const models=readFileSync('desktop/renderer/src/model-settings.tsx','utf8');
 assert.match(models,/<option value="keychain">系统凭据（Mac 钥匙串 \/ Windows 凭据管理器）<\/option>/);
 assert.doesNotMatch(models,/>Mac 钥匙串</);
});

test('mail settings gate OAuth credential inputs and submission on host availability',()=>{
 const panel=readFileSync('desktop/renderer/src/mail-connectors.tsx','utf8');
 assert.match(panel,/officialOAuth=data\?\.oauthAvailability\?\.\[selected\?\.provider\]===true/);
 assert.match(panel,/officialOAuth\?\{\}:\{clientId:draft\.clientId,\.\.\.\(draft\.clientSecret\?/);
 assert.match(panel,/\{!officialOAuth&&<><label>Client ID[\s\S]*?<label>Client Secret[\s\S]*?<\/label><\/>\}/);
});

test('external Agent setup retains existing sources and shows Build guidance for Lingee',()=>{
 const flows=readFileSync('desktop/renderer/src/flows.tsx','utf8');
 const connect=flows.slice(flows.indexOf('export function AgentConnect'),flows.indexOf('export function WelcomeFlow'));
 assert.deepEqual(SESSION_AGENT_SOURCES.map(source=>source.id),['lingee','workbuddy','doubao-work','qwen-work','other']);
 assert.match(connect,/<select value=\{driver\}[^>]*>[\s\S]*?SESSION_AGENT_SOURCES\.map\(/);
 assert.match(connect,/api\.inviteAgent\(\{name,driver,requestId:/);
 assert.match(connect,/driver===LINGEE_SESSION_AGENT\s*\?'[^']*开发（Build）/);
});
