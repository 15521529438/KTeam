import {useCallback, useEffect, useRef, useState} from 'react';
import {api} from './api';
import {clientPlatform} from './platform';

type Settings = Awaited<ReturnType<typeof api.pointAskSettings>>;
type Shortcut = Settings['shortcut'];

export function PointAskSettings() {
  const available = !!window.kteam?.pointAskSettings && clientPlatform() === 'mac';
  const [settings, setSettings] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
      setError('随处问快捷键读取失败。');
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

  async function save(shortcut: Shortcut) {
    if (!settings?.supported || busy || saving.current || (shortcut === settings.shortcut && !settings.conflict)) return;
    saving.current = true;
    setBusy(true);
    setError('');
    let notice = '';
    try {
      setSettings(await api.savePointAskSettings({shortcut, expectedRevision: settings.revision}));
    } catch (e) {
      const code = e instanceof Error ? e.message : String(e);
      if (code === 'point_settings_changed') {
        notice = '随处问快捷键已在其他位置更改，请重新选择。';
        refreshAfterSave.current = true;
      } else {
        notice = code === 'point_shortcut_taken' ? '这个快捷键已被占用，请选择其他组合。' : '随处问快捷键保存失败，请重试。';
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

  if (!available) return null;
  return <PointAskShortcutField settings={settings} busy={busy} error={error} onSave={save} retry={() => void refresh()}/>;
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
