import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {Arch} from 'builder-util';

export function buildVoiceDisclosure(point, output) {
  // Node distributions include the stable C API. No Electron headers or ABI-specific rebuild.
  const include = join(dirname(realpathSync(process.execPath)), '..', 'include', 'node');
  if (!existsSync(join(include, 'node_api.h'))) throw Error('mac_build_node_api_headers_missing');
  const scratch = mkdtempSync(join(tmpdir(), 'kteam-disclosure-'));
  const object = join(scratch, 'VoiceDisclosure.o');
  const target = ['-target', 'arm64-apple-macos12.0'];
  // Only these Node-API imports may resolve at load time. Missing Swift definitions fail the build.
  const imports = ['get_cb_info', 'get_value_string_utf8', 'get_boolean', 'throw_error', 'define_properties'];
  try {
    execFileSync('xcrun', ['--sdk', 'macosx', 'clang', '-std=c11', '-O2', ...target, '-DNAPI_VERSION=8',
      '-I', include, '-c', join(point, 'VoiceDisclosure.c'), '-o', object], {stdio:'inherit'});
    execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-swift-version', '5', '-O', ...target,
      '-D', 'KTEAM_HOST_DISCLOSURE', '-emit-library', '-module-name', 'KTeamVoiceDisclosure',
      '-framework', 'Security', '-Xlinker', '-install_name', '-Xlinker', '@rpath/voice-disclosure.node',
      ...imports.flatMap(name => ['-Xlinker', '-U', '-Xlinker', '_napi_' + name]),
      '-Xlinker', '-exported_symbol', '-Xlinker', '_napi_register_module_v1',
      '-Xlinker', '-exported_symbol', '-Xlinker', '_node_api_module_get_api_version_v1',
      join(point, 'AssistCapture.swift'), join(point, 'AssistStream.swift'), object, '-o', output], {stdio:'inherit'});
  } finally {
    rmSync(scratch, {recursive:true, force:true});
  }
}

export default function packMacPersonal({electronPlatformName, arch, appOutDir, packager}) {
  if (electronPlatformName !== 'darwin' || arch !== Arch.arm64) return;
  if (process.platform !== 'darwin') throw Error('KTeam Mac Connector requires the Xcode macOS SDK');
  const appContents = join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents');
  const contents = join(appContents, 'Helpers', 'KTeam Mac Connector.app', 'Contents');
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
    join(point, 'AssistCapture.swift'), join(point, 'AssistStream.swift'), join(point, 'AssistGuide.swift'), join(point, 'AssistApplication.swift'), join(point, 'Selection.swift'), join(point, 'MessageSelection.swift'), join(point, 'CanvasSelection.swift'),
    join(point, 'LocalRecognition.swift'), join(point, 'PanelLayout.swift'), join(point, 'Chat.swift'),
    join(point, 'PermissionCard.swift'), join(point, 'PermissionGuide.swift'), join(point, 'VoiceOption.swift'), join(point, 'main.swift'),
    '-o', join(appContents, 'Helpers', 'KTeamPoint')], {stdio: 'inherit'});
  buildVoiceDisclosure(point, join(appContents, 'Resources', 'voice-disclosure.node'));
}
