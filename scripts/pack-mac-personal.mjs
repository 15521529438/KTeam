import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Arch} from 'builder-util';

export default function packMacPersonal({electronPlatformName, arch, appOutDir, packager}) {
  if (electronPlatformName !== 'darwin' || arch !== Arch.arm64) return;
  if (process.platform !== 'darwin') throw Error('KTeam Mac Connector requires the Xcode macOS SDK');
  const contents = join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents',
    'Helpers', 'KTeam Mac Connector.app', 'Contents');
  mkdirSync(join(contents, 'MacOS'), {recursive: true});
  const keys = ['NSCalendarsUsageDescription', 'NSCalendarsFullAccessUsageDescription',
    'NSRemindersUsageDescription', 'NSRemindersFullAccessUsageDescription',
    'NSLocationUsageDescription', 'NSLocationWhenInUseUsageDescription'];
  const escapeXml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const info = packager.platformSpecificBuildOptions.extendInfo;
  const entries = {
    CFBundleIdentifier: 'com.kteam.desktop.mac-personal', CFBundleName: 'KTeam Mac Connector',
    CFBundleDisplayName: 'KTeam', CFBundleExecutable: 'KTeamMacConnector',
    CFBundlePackageType: 'APPL', CFBundleVersion: packager.appInfo.version,
    LSMinimumSystemVersion: '12.0', ...Object.fromEntries(keys.map(key => [key, info[key]])),
  };
  const plist = join(contents, 'Info.plist');
  writeFileSync(plist, '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>\n' +
    Object.entries(entries).map(([key, value]) => '<key>' + key + '</key><string>' + escapeXml(value) + '</string>').join('\n') +
    '\n</dict></plist>\n');
  execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-swift-version', '5', '-O', '-target', 'arm64-apple-macos12.0',
    '-framework', 'AppKit', '-framework', 'EventKit', '-framework', 'CoreLocation', '-framework', 'MapKit',
    join(packager.projectDir, 'desktop', 'mac-personal', 'bridge.swift'),
    '-o', join(contents, 'MacOS', 'KTeamMacConnector')], {stdio: 'inherit'});
  const point = join(packager.projectDir, 'desktop', 'point-ask');
  execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-swift-version', '5', '-O', '-target', 'arm64-apple-macos12.0',
    join(point, 'AssistCapture.swift'), join(point, 'AssistStream.swift'), join(point, 'AssistGuide.swift'), join(point, 'Selection.swift'), join(point, 'MessageSelection.swift'), join(point, 'CanvasSelection.swift'),
    join(point, 'LocalRecognition.swift'), join(point, 'PanelLayout.swift'), join(point, 'Chat.swift'),
    join(point, 'PermissionCard.swift'), join(point, 'PermissionGuide.swift'), join(point, 'VoiceOption.swift'), join(point, 'main.swift'),
    '-o', join(contents, '..', '..', 'KTeamPoint')], {stdio: 'inherit'});
}
