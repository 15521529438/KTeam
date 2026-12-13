import {test} from 'node:test';import assert from 'node:assert/strict';import {computerPermissionSettingsUrl} from '../desktop/computer-permissions.js';
test('computer permission actions accept only fixed Mac panes and reject arbitrary URLs and unsupported platforms',()=>{for(const permission of ['accessibility','screen-recording','automation'])assert.match(computerPermissionSettingsUrl({permission},'darwin'),/^x-apple.systempreferences:/);assert.throws(()=>computerPermissionSettingsUrl({permission:'https://example.test'},'darwin'));assert.throws(()=>computerPermissionSettingsUrl({permission:'automation',url:'file:///private'},'darwin'));assert.throws(()=>computerPermissionSettingsUrl({permission:'automation'},'win32'));});

test('iMessage permission links select only the two intended System Settings destinations',()=>{
 const base='x-apple.systempreferences:com.apple.preference.security?';
 assert.equal(computerPermissionSettingsUrl({permission:'full-disk-access'},'darwin'),base+'Privacy_AllFiles');
 assert.equal(computerPermissionSettingsUrl({permission:'automation'},'darwin'),base+'Privacy_Automation');
 for(const input of [{permission:'full-disk-access',url:'file:///private'},{permission:'full-disk-access',path:'/tmp/other.app'},
   {permission:'full-disk-access?url=other'},{permission:'__proto__'},{permission:['automation']}]){
  assert.throws(()=>computerPermissionSettingsUrl(input,'darwin'));
 }
 for(const platform of ['win32','linux'] as const){
  assert.throws(()=>computerPermissionSettingsUrl({permission:'full-disk-access'},platform),/desktop_action_unavailable/);
 }
});
