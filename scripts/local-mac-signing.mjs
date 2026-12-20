import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

// Bundle resource seals protect these files. Signing each separately requests
// hundreds of additional timestamps and can restart the entire signing job.
export const sealedResources = '[.](pak|bcmap|png|webp|gif|ttf|pfb|icc|ico|icns)$';

export function signingTeam(app) {
  const result = spawnSync('/usr/bin/codesign', ['-dvv', app], {encoding:'utf8'});
  if (result.status !== 0) throw Error('local_mac_signature_unreadable');
  const details = result.stderr;
  if (/^Signature=adhoc$/m.test(details)) return null;
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(details)?.[1];
  if (!team || !/^Authority=Developer ID Application:/m.test(details)) {
    throw Error('local_mac_expected_developer_id');
  }
  return team;
}

export function selectLocalIdentity(identities, team) {
  const matches = new Map();
  for (const line of identities.split('\n')) {
    const match = /^\s*\d+\)\s+([A-F0-9]{40}) "Developer ID Application: .+ \(([A-Z0-9]{10})\)"\s*$/i.exec(line);
    if (match && (!team || match[2] === team)) matches.set(match[1], match[2]);
  }
  if (matches.size > 1) throw Error('local_mac_ambiguous_identity');
  const [hash, teamId] = matches.entries().next().value ?? [];
  if (team && !hash) throw Error('local_mac_installed_team_certificate_missing');
  return hash ? {hash,team:teamId} : null;
}

export function localIdentity() {
  const installed = '/Applications/KTeam.app';
  const team = existsSync(installed) ? signingTeam(installed) : null;
  const identities = execFileSync('/usr/bin/security', ['find-identity','-v','-p','codesigning'], {encoding:'utf8'});
  return selectLocalIdentity(identities, team);
}

export function verifyLocalTeam(app, team) {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw Error('local_mac_invalid_team');
  for (const [path, id] of [
    [app, 'com.kteam.desktop'],
    [join(app, 'Contents/Helpers/KTeamPoint'), 'KTeamPoint'],
    [join(app, 'Contents/Helpers/KTeam Mac Connector.app'), 'com.kteam.desktop.mac-personal'],
    [join(app, 'Contents/Resources/voice-disclosure.node'), null],
  ]) {
    const requirement = (id ? 'identifier "' + id + '" and ' : '') +
      'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "' + team + '"';
    execFileSync('/usr/bin/codesign', ['--verify','--strict','-R='+requirement,path], {stdio:'inherit'});
  }
}
