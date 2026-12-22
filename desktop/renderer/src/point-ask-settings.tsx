import {useCallback, useEffect, useRef, useState} from 'react';
import {ArrowUpRight, Check, MousePointer2, Scan} from 'lucide-react';
import type {PointPermission, PointPermissions, PointShortcutChange} from '../../point-shortcut';
import {inputSourceHint, shortcutKeys, voiceShortcuts, type VoiceShortcut} from '../../voice-shortcut';
import {api} from './api';
import {clientPlatform} from './platform';

type Settings = Awaited<ReturnType<typeof api.pointAskSettings>>;
type Shortcut = Settings['shortcut'];

export function PointAskSettings() {
  const available = !!window.kteam?.pointAskSettings && clientPlatform() === 'mac';
  const [settings, setSettings] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState<PointPermission>();
  const [error, setError] = useState('');
  const [voiceError, setVoiceError] = useState(false);
  const readId = useRef(0);
  const saving = useRef(false);
  const refreshAfterSave = useRef(false);

  const refresh = useCallback(async (notice = '') => {
    if (saving.current) {
      refreshAfterSave.current = true;
      return;
    }
    const id = ++readId.current;
    setBusy(true);
    setError(notice);
    try {
      const current = await api.pointAskSettings();
      if (id === readId.current) setSettings(current);
    } catch {
      if (id !== readId.current) return;
      setSettings(undefined);
      setVoiceError(false);
      setError('快捷键读取失败。');
    } finally {
      if (id === readId.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!available) return;
    const reload = () => { if (!document.hidden) void refresh(); };
    const unsubscribe = api.onPointAskSettingsChanged?.(reload);
    window.addEventListener('focus', reload);
    document.addEventListener('visibilitychange', reload);
    reload();
    return () => {
      ++readId.current;
      unsubscribe?.();
      window.removeEventListener('focus', reload);
      document.removeEventListener('visibilitychange', reload);
    };
  }, [available, refresh]);

  async function save(input: PointShortcutChange) {
    if (!settings?.supported || busy || saving.current) return;
    const voice = 'voiceShortcut' in input;
    const name = voice ? '语音协作' : '随处问';
    setVoiceError(voice);
    saving.current = true;
    setBusy(true);
    setError('');
    let notice = '';
    try {
      setSettings(await api.savePointAskSettings(input));
    } catch (e) {
      const code = e instanceof Error ? e.message : String(e);
      if (code === 'point_settings_changed') {
        notice = name + '快捷键已在其他位置更改，请重新选择。';
        refreshAfterSave.current = true;
      } else {
        const ctrlSpace = voice && shortcutKeys(input.voiceShortcut).includes('Control+Space');
        notice = code === 'point_shortcut_taken'
          ? '这个快捷键已被占用。' + (ctrlSpace ? inputSourceHint : '请选择其他组合。')
          : name + '快捷键保存失败，请重试。';
      }
    } finally {
      saving.current = false;
      if (refreshAfterSave.current) {
        refreshAfterSave.current = false;
        void refresh(notice);
      } else {
        setError(notice);
        setBusy(false);
      }
    }
  }

  async function openPermission(permission: PointPermission) {
    if (opening || busy || !settings?.supported) return;
    setError('');
    setVoiceError(false);
    setOpening(permission);
    try {
      await api.openPointAskPermission({permission});
    } catch {
      setError('未能打开权限引导，请重试。');
    } finally {
      setOpening(undefined);
    }
  }

  if (!available) return null;
  return <>
    <PointAskShortcutField settings={settings} busy={busy || !!opening} error={voiceError ? '' : error}
      onSave={shortcut => settings && void save({shortcut, expectedRevision: settings.revision})} retry={() => void refresh()}/>
    {settings?.supported && settings.permissions && <PointAskPermissions permissions={settings.permissions}
      busy={busy} opening={opening} onOpen={openPermission}/>}
    {settings?.supported && settings.voice && <VoiceShortcutField settings={settings.voice} busy={busy || !!opening}
      error={voiceError ? error : ''} onSave={voiceShortcut => settings.voice && void save({voiceShortcut, expectedRevision: settings.voice.revision})}/>}
  </>;
}

const permissionRows = [
  ['accessibility', MousePointer2, '辅助功能', '点选文字或整条消息'],
  ['screen-recording', Scan, '屏幕录制', '框选截图与本机文字识别'],
] as const;

export function PointAskPermissions({permissions, busy, opening, onOpen}: {
  permissions: PointPermissions; busy: boolean; opening?: PointPermission; onOpen: (permission: PointPermission) => void;
}) {
  return <div className="point-permissions" role="group" aria-label="随处问权限">
    {permissionRows.map(([permission, Icon, label, purpose]) => {
      const status = permissions[permission];
      const granted = status === 'granted';
      const restricted = status === 'restricted';
      return <div className="point-permission" key={permission}>
        <Icon size={15} aria-hidden="true"/>
        <span>{label}</span>
        <small>{purpose}</small>
        <span className="point-permission-status" data-granted={granted} role="status">
          {granted && <Check size={14} aria-hidden="true"/>}
          {granted ? '已允许' : restricted ? '系统限制' : status === 'unknown' ? '状态未知' : '未允许'}
        </span>
        {!granted && !restricted && <button type="button" className="text-link"
          aria-label={'设置随处问的' + label + '权限'} disabled={busy || !!opening} onClick={() => onOpen(permission)}>
          {opening === permission ? '打开中…' : '去设置'}<ArrowUpRight size={13} aria-hidden="true"/>
        </button>}
      </div>;
    })}
  </div>;
}

export function PointAskShortcutField({settings, busy, error, onSave, retry}: {
  settings?: Settings; busy: boolean; error: string; onSave: (shortcut: Shortcut) => void; retry: () => void;
}) {
  if (settings?.supported === false) return null;
  return <>
    <label className="settings-field">
      <span>随处问快捷键<small>在任意应用中提问，默认沿用小K助理的会话。</small></span>
      <select aria-label="随处问快捷键" disabled={busy || !settings} value={settings?.shortcut ?? ''}
        onChange={event => onSave(event.target.value as Shortcut)}>
        {!settings && <option value="">{error ? '读取失败' : '正在读取…'}</option>}
        <option value="Command+Shift+Space">⇧⌘ 空格</option>
        <option value="Alt+Space">⌥ 空格</option>
        <option value="off">关闭全局快捷键</option>
      </select>
    </label>
    {(error || settings?.conflict) && <div className="settings-error" role="alert">
      <p>{error || '原快捷键已被占用，上方显示的是当前生效的设置。'}</p>
      {!settings && <button className="secondary" disabled={busy} onClick={retry}>重新读取</button>}
      {settings?.conflict && <button className="secondary" disabled={busy} onClick={() => onSave(settings.shortcut)}>保留当前设置</button>}
    </div>}
  </>;
}

export function VoiceShortcutField({settings, busy, error, onSave}: {
  settings: NonNullable<Settings['voice']>; busy: boolean; error: string; onSave: (shortcut: VoiceShortcut) => void;
}) {
  const keys = shortcutKeys(settings.shortcut);
  return <>
    <label className="settings-field">
      <span>语音协作快捷键<small>唤起后自动开启麦克风。在操作模式下，KTeam 会按需将当前窗口画面发给模型。{keys.includes('OptionTap') && '单独按下左或右 Option，松开时触发，组合键不触发。再次轻按可收起空白语音条或打断当前一轮。'}{keys.includes('Control+Space') && inputSourceHint}</small></span>
      <select aria-label="语音协作快捷键" disabled={busy} value={settings.shortcut}
        onChange={event => onSave(event.target.value as VoiceShortcut)}>
        {voiceShortcuts.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
    </label>
    {(error || settings.conflict) && <div className="settings-error" role="alert">
      <p>{error || '原快捷键不可用，上方显示的是当前生效的设置。'}</p>
      {settings.conflict && <button className="secondary" disabled={busy} onClick={() => onSave(settings.shortcut)}>
        保留当前设置
      </button>}
    </div>}
  </>;
}
