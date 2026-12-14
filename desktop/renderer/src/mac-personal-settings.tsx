import {useEffect, useRef, useState} from 'react';
import {
  macPersonalErrors, type Capability, type Grant, type Scope,
} from '../../../src/service/mac-personal-contract';
import {api, explain, type Room} from './api';

export interface MacPersonalView {
  supported: boolean;
  grant: Grant | null;
  permissions: Partial<Record<Capability, string>>;
}
const labels: Record<Capability, string> = {event: '日历', reminder: '提醒事项', location: '地点'};

export function MacPersonalSettings() {
  const [view, setView] = useState<MacPersonalView>();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const failure = (e: unknown) => {
    const code = (e as Error).message;
    setError(Object.hasOwn(macPersonalErrors, code) ? macPersonalErrors[code as keyof typeof macPersonalErrors] : explain(e));
  };
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      if (working.current) return;
      try {
        const next = await api.macPersonalSettings();
        if (!alive || working.current) return;
        setView(next);
        if (!next.supported) return;
        const result = await api.teams();
        if (alive) setRooms(result.rooms.filter(room => (room.kind === 'direct' || room.kind === 'assistant') && room.botId));
      } catch (e) {
        if (alive && !working.current) failure(e);
      }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {alive = false; window.removeEventListener('focus', refresh);};
  }, []);
  const change = async (input: {action: 'request' | 'disconnect'; capability: Capability} | {action: 'scope'; scope: Scope | null}) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      setView(await api.controlMacPersonal({...input, revision: view?.grant?.revision ?? null}));
    } catch (e) {
      try {setView(await api.macPersonalSettings());} catch {}
      failure(e);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return <section className="settings-block">
    <h2>Mac 日历、提醒事项和地点</h2>
    <p className="settings-description">适用于搭载 Apple 芯片的 Mac。KTeam 按需向你选定的一对一会话提供数据，每次创建或修改都需要你在桌面批准。</p>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {view?.supported === false && <p role="status">{macPersonalErrors.mac_personal_unsupported}</p>}
    {!view && !error && <p role="status">正在查看 Mac 连接器状态…</p>}
    {view?.supported && <>
      {Object.entries(labels).map(([key, label]) => {
        const cap = key as Capability;
        const connected = view.grant?.enabled.includes(cap);
        const status = view.permissions[cap];
        return <div className="settings-row" key={cap}>
          <div><strong>{label}</strong>
            <p className="settings-description">{connected ? '已连接' : status === 'denied'
              ? '系统未授权。请在「系统设置 → 隐私与安全性」中允许 KTeam，再重新申请。'
              : status === 'undetermined' ? '等待系统授权' : '系统已授权，KTeam 尚未连接'}</p>
          </div>
          <button className="secondary" disabled={busy} onClick={() => void change({
            action: connected ? 'disconnect' : 'request', capability: cap,
          })}>{connected ? '断开连接' : status === 'denied' ? '重新申请' : '申请授权'}</button>
        </div>;
      })}
      <label className="settings-field"><span>允许访问的会话</span>
        <select disabled={busy || !view.grant} value={view.grant?.scope?.roomId ?? ''} onChange={event => {
          const room = rooms.find(room => room.roomId === event.target.value);
          void change({action: 'scope', scope: room?.botId ? {botId: room.botId, roomId: room.roomId} : null});
        }}>
          <option value="">无</option>
          {view.grant?.scope && !rooms.some(room => room.roomId === view.grant?.scope?.roomId) &&
            <option value={view.grant.scope.roomId}>原会话（当前不可选）</option>}
          {rooms.map(room => <option key={room.roomId} value={room.roomId}>{room.title}</option>)}
        </select>
      </label>
      {busy && <p role="status">正在处理授权设置…</p>}
    </>}
  </section>;
}
