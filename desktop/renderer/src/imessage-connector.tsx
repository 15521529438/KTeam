import {useEffect, useRef, useState} from 'react';
import {ArrowUpRight, ChevronDown, Laptop, MessageCircle} from 'lucide-react';
import {
  imessageErrors, type IMessagePermissions, type IMessageView, type Scope,
} from '../../../src/service/imessage/contract';
import {api, explain, type Bot, type Room} from './api';
import {SettingToggle} from './settings-shared';

const unavailable: Record<NonNullable<IMessageView['reason']>, string> = {
  windows: 'Windows 不能连接本机 iMessage。请在 Mac 上连接。',
  'mac-without-messages': '这台 Mac 无法使用本机「信息」，不能连接 iMessage。',
  other: imessageErrors.imessage_unsupported,
};
const panes = {
  'full-disk-access': '完全磁盘访问权限',
  automation: '自动化',
};
type Pane = keyof typeof panes;
type Member = Scope & {name: string};
type Control = {action: 'connect' | 'disconnect' | 'check'} |
  {action: 'scope'; scope: Scope; permissions: IMessagePermissions} | {action: 'scope'; scope: null};
type OpenChat = (roomId: string) => Promise<void>;

export function imessageMembers(rooms: Room[], bots: Bot[]): Member[] {
  const hosted = new Map(bots.filter(bot => bot.binding?.kind === 'xiaok-hosted').map(bot => [bot.id, bot]));
  return rooms.filter(room => room.kind === 'direct' || room.kind === 'assistant')
    .sort((a, b) => Number(b.kind === 'assistant') - Number(a.kind === 'assistant'))
    .flatMap(({roomId, botId, title}) => {
      const bot = botId && hosted.get(botId);
      return bot ? [{roomId, botId: bot.id, name: title || bot.name}] : [];
    });
}

export function IMessagePanel({view, members, busy, error, onControl, onOpenPane, onOpenConversation}: {
  view: IMessageView; members: Member[]; busy: boolean; error: string;
  onControl: (input: Control) => Promise<boolean>; onOpenPane: (pane: Pane) => Promise<boolean>; onOpenConversation: OpenChat;
}) {
  const [expanded, setExpanded] = useState(false);
  const [chosen, setChosen] = useState<Scope>();
  const [pending, setPending] = useState<Member>();
  const [failedPane, setFailedPane] = useState<Pane>();
  const [checked, setChecked] = useState(false);
  useEffect(() => {setPending(undefined); setChecked(false);}, [view.revision]);
  const connected = view.phase === 'connected';
  const required = error === 'imessage_permission_required' ? 'full-disk-access'
    : error === 'imessage_automation_required' ? 'automation' : undefined;
  const status = !view.supported ? '不可用' : required ? '需要授权' : connected ? '已连接' : '未连接';
  const find = (scope: Scope) => members.find(m => m.roomId === scope.roomId && m.botId === scope.botId);
  const member = view.scope ? find(view.scope) : chosen ? find(chosen) : members[0];
  const locked = busy || !!pending || !view.revision;
  const pick = (id: string) => {
    const next = members.find(m => m.roomId === id);
    if (view.scope) setPending(next);
    else setChosen(next);
  };
  const revoke = async () => {
    if (await onControl({action: 'scope', scope: null})) setChosen(pending);
    setPending(undefined);
  };
  const toggle = (tool: keyof IMessagePermissions, enabled: boolean) => {
    if (!member || locked) return;
    const permissions = {...view.permissions, [tool]: enabled};
    const {roomId, botId} = member;
    setChosen(member);
    void onControl(permissions.read || permissions.send
      ? {action: 'scope', scope: {roomId, botId}, permissions}
      : {action: 'scope', scope: null});
  };
  const link = (permission: Pane) =>
    <button type="button" className="imessage-pill" disabled={busy} aria-label={'打开' + panes[permission]}
      onClick={async () => {
        setChecked(false);
        setFailedPane(await onOpenPane(permission) ? undefined : permission);
      }}>{required ? '打开' + panes[permission] : panes[permission]}<ArrowUpRight size={14} aria-hidden="true"/></button>;
  const check = async () => {
    setChecked(false);
    setFailedPane(undefined);
    const ok = await onControl({action: connected ? 'check' : 'connect'});
    setChecked(ok && connected);
  };
  return <section className="settings-block imessage" aria-label="iMessage">
    <div className="imessage-heading">
      <span className="imessage-icon" aria-hidden="true"><MessageCircle size={44} strokeWidth={1} fill="currentColor"/></span>
      <div><h2>信息</h2><p role="status"><Laptop size={15} aria-hidden="true"/>{view.supported ? '这台 Mac · ' : ''}{status}</p></div>
    </div>
    <p>读取和发送 iMessage</p>
    {!view.supported ? <p>{unavailable[view.reason ?? 'other']}</p> : <>
      <h3>系统权限</h3>
      <div className="imessage-group">
        <div className="imessage-row">
          <div>KTeam 访问「信息」
            {!error && <p>{connected ? checked ? '已获系统授权' : '连接时已获系统授权' : '请先在这台 Mac 的「信息」中登录 iMessage'}</p>}
          </div>
          {connected && !error
            ? <button type="button" className="imessage-pill" aria-expanded={expanded} disabled={busy}
              onClick={() => {setExpanded(!expanded); setFailedPane(undefined);}}>权限设置<ChevronDown size={14} aria-hidden="true"/></button>
            : <button type="button" className="imessage-pill primary" disabled={busy} onClick={check}>
              {connected ? '重新检查' : error ? '重新连接' : '连接 iMessage'}</button>}
        </div>
        {required && <div role="alert" className="imessage-row imessage-warning">
          <div>{required === 'full-disk-access' ? <>无法读取本机「信息」
            <p>开启 KTeam。若列表中没有 KTeam，点「＋」从「应用程序」添加。按提示重新打开 KTeam 后重试。</p></>
            : <>请允许 KTeam 控制「信息」
              <p>在「自动化」中展开 KTeam，开启「信息」后重试。若找不到 KTeam，请重新连接并点「允许」。</p></>}
          </div>{link(required)}
        </div>}
        {error && !required && <p className="imessage-warning" role="alert">{explain(error)}</p>}
        {(!connected || expanded || error) && !required && <div className="imessage-row imessage-actions">
          {link('full-disk-access')}{link('automation')}
          {connected && !error && <button type="button" disabled={busy} onClick={check}>检查连接</button>}
          {checked && !error && <p role="status">连接正常</p>}
        </div>}
        {failedPane && <p className="imessage-warning" role="alert">无法打开系统设置。请在「系统设置」中搜索「{panes[failedPane]}」。</p>}
        {connected && (expanded || error) && <div className="imessage-row">
          <button type="button" disabled={busy} className="imessage-disconnect" onClick={() => void onControl({action: 'disconnect'})}>断开连接</button>
        </div>}
      </div>
      {connected && <>
        <h3>成员权限</h3>
        <div className="imessage-group">
          {view.scope && !member ? <div className="imessage-row">
            <span>{busy ? '正在核对已授权成员…' : '已保留原授权，当前找不到对应的私聊。'}</span><button type="button" className="imessage-pill" disabled={busy} onClick={() => void revoke()}>取消授权</button>
          </div> : members.length ? <label className="imessage-row">使用成员
            <span className="imessage-picker">
              <select value={member?.roomId ?? ''} disabled={locked} onChange={event => pick(event.target.value)}>
                {!member && <option value="" disabled>选择成员</option>}
                {members.map(m => <option key={m.roomId} value={m.roomId}>{m.name}</option>)}
              </select><ChevronDown size={14} aria-hidden="true"/>
            </span>
          </label> : <div className="imessage-row">先与小K助理或本机成员开始私聊，即可开启工具。</div>}
          {pending && <div className="imessage-row imessage-confirm" role="group" aria-label="切换成员">
            <p>切换到{pending.name}会关闭当前成员的所有工具。请为新成员单独开启。</p>
            <button type="button" disabled={busy} onClick={() => setPending(undefined)}>取消</button>
            <button type="button" disabled={busy} className="imessage-pill" onClick={() => void revoke()}>确认切换</button>
          </div>}
          <SettingToggle label="读取消息" description="查看最近的对话和消息" checked={view.permissions.read}
            disabled={locked || !member || (!!required && !view.permissions.read)} onChange={value => toggle('read', value)}/>
          <SettingToggle label="发送消息" description="每次发送前由你确认收件人和完整正文" checked={view.permissions.send}
            disabled={locked || !member || (!!required && !view.permissions.send)} onChange={value => toggle('send', value)}/>
        </div>
        {member && <div className="imessage-footer">
          {view.scope ? <>仅在与{member.name}的私聊中可用
            <button type="button" disabled={locked || !!required} onClick={() => void onOpenConversation(member.roomId)}>去对话<ArrowUpRight size={14} aria-hidden="true"/></button>
          </> : <>开启后，只有{member.name}能在私聊中使用所选工具。</>}
        </div>}
      </>}
    </>}
  </section>;
}

export function IMessageSettings({onOpenConversation}: {onOpenConversation: OpenChat}) {
  const [view, setView] = useState<IMessageView>();
  const [members, setMembers] = useState<Member[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const working = useRef(false);
  const load = async () => {
    const next = await api.imessageSettings();
    setView(next);
    if (next.phase !== 'connected') {setMembers([]); return;}
    const [{rooms}, {bots}] = await Promise.all([api.teams(), api.bots()]);
    setMembers(imessageMembers(rooms, bots));
  };
  const run = async (work: () => Promise<void>, report = true) => {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    try {await work(); return true;}
    catch (reason) {
      if (report) setError(reason instanceof Error ? reason.message : 'imessage_unavailable');
      return false;
    } finally {working.current = false; setBusy(false);}
  };
  useEffect(() => {
    const refresh = () => {void run(load);};
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const control = (input: Control) => run(async () => {
    const next = await api.controlIMessage(input.action === 'connect' ? input : {...input, revision: view?.revision})
      .catch(async reason => {
        try {await load();} catch { /* Preserve the actionable connection error. */ }
        throw reason;
      });
    setView(next);
    if (input.action !== 'scope' || (error !== 'imessage_permission_required' && error !== 'imessage_automation_required')) setError('');
    if (input.action === 'connect' || input.action === 'check') await load();
  });
  if (!view) return <section className="settings-block"><h2>信息</h2>
    {error ? <p role="alert">{explain(error)} <button type="button" disabled={busy} onClick={() => void run(async () => {await load(); setError('');})}>重试</button></p>
      : <p role="status">正在查看 iMessage 连接状态…</p>}
  </section>;
  return <IMessagePanel key={view.phase} view={view} members={members} busy={busy} error={error}
    onControl={control} onOpenConversation={async id => {await run(() => onOpenConversation(id));}}
    onOpenPane={permission => run(async () => {await api.openComputerPermissionSettings({permission});}, false)}/>;
}
