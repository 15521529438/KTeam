import assert from 'node:assert/strict';
import {test} from 'node:test';

const {sealedResources, selectLocalIdentity, verifyLocalTeam} = await import(new URL('../../scripts/local-mac-signing.mjs', import.meta.url).href);
const first = 'A'.repeat(40), second = 'B'.repeat(40);
const team = 'EXAMPLE123', other = 'EXAMPLE456';
const primary = '  1) ' + first + ' "Developer ID Application: Example (' + team + ')"';
const alternative = '  2) ' + second + ' "Developer ID Application: Example (' + other + ')"';

test('local signing follows the installed team and ignores unrelated signing identities', () => {
  const development = primary.replace('Developer ID Application', 'Apple Development');
  assert.equal(selectLocalIdentity(development, null), null);
  assert.deepEqual(selectLocalIdentity(primary, null), {hash:first,team});
  assert.deepEqual(selectLocalIdentity([alternative,primary,development,primary].join('\n'), team), {hash:first,team});
});

test('local signing never silently replaces an installed identity or guesses between certificates', () => {
  for (const input of ['', alternative, primary.replace('Developer ID Application', 'Developer ID Installer')]) {
    assert.throws(() => selectLocalIdentity(input, team), /installed_team_certificate_missing/);
  }
  assert.throws(() => selectLocalIdentity(primary+'\n'+alternative, null), /ambiguous_identity/);
  assert.throws(() => selectLocalIdentity(primary+'\n'+alternative.replace(other,team), team), /ambiguous_identity/);
  assert.throws(() => verifyLocalTeam('fixture.app', 'invalid'), /invalid_team/);
});

test('macOS parses the inline requirement and rejects a signed executable with another identity',
  {skip: process.platform !== 'darwin'}, () => {
    // codesign returns 3 specifically for a failed requirement, 1 for invalid syntax.
    assert.throws(() => verifyLocalTeam('/usr/bin/true', team), {status:3});
  });

test('only static resources can rely on the bundle seal instead of an individual signature', () => {
  const resource = new RegExp(sealedResources);
  for (const file of ['en.lproj/locale.pak', 'map.bcmap', 'cover.webp', 'icon.png']) assert.match(file, resource);
  for (const file of ['KTeamPoint', 'KTeam Mac Connector.app', 'voice-disclosure.node', 'addon.node', 'Python', 'lib.dylib',
    'native.so', 'app.asar', 'image.png/worker', 'test.pak.exe']) assert.doesNotMatch(file, resource);
});
