import {useEffect, useRef, useState} from 'react';
import {ArrowUpRight} from 'lucide-react';
import {
  imessageErrors, type ChatMessage, type Conversation, type IMessageView, type Scope,
} from '../../../src/service/imessage/contract';
import {api, explain, type Room} from './api';

const unavailable: Record<NonNullable<IMessageView['reason']>, string> = {
  windows: 'Windows 不能连接本机 iMessage。请在可使用本机「信息」的 Mac 上连接。',
  'mac-without-messages': '这台 Mac 无法使用本机「信息」，不能连接 iMessage。',
  other: imessageErrors.imessage_unsupported,
};

const privacyPanes = {
  'full-disk-access': {label: '完全磁盘访问权限', description: '读取本机「信息」中的会话和消息'},
  automation: {label: '自动化', description: '检查登录状态，并在你批准后通过「信息」发送'},
};
type PrivacyPane = keyof typeof privacyPanes;

export function IMessagePermissions({required, busy}: {required?: PrivacyPane; busy: boolean}) {
  const [opening, setOpening] = useState<PrivacyPane>();
  const [failed, setFailed] = useState<PrivacyPane>();
  const pending = useRef(false);
  const open = async (permission: PrivacyPane) => {
    if (pending.current || busy) return;
    pending.current = true;
    setOpening(permission);
    setFailed(undefined);
    try {await api.openComputerPermissionSettings({permission});}
    catch {setFailed(permission);}
    finally {pending.current = false; setOpening(undefined);}
  };
  const link = (pane: PrivacyPane) => {
    const label = privacyPanes[pane].label;
    return <button type="button" className={required ? 'secondary' : 'text-link'}
      aria-label={'打开' + label} disabled={busy || !!opening} onClick={() => void open(pane)}>
      {opening === pane ? '打开中…' : required ? '打开' + label : label}<ArrowUpRight size={14} aria-hidden="true"/>
    </button>;
  };
  return <div className="imessage-permissions">
    {required ? <div className="settings-error" role="alert">
      {required === 'full-disk-access' ? <>
        <strong>无法读取本机「信息」</strong>
        <p>在权限列表中开启 KTeam。若列表中没有 KTeam，点「＋」从「应用程序」添加。按系统提示重新打开 KTeam 后重试。</p>
      </> : <>
        <strong>需要允许 KTeam 控制「信息」</strong>
        <p>在「自动化」中展开 KTeam，开启「信息」后重试。若列表中没有 KTeam，请重新连接并在系统提示中点「允许」。</p>
      </>}
      {link(required)}
    </div> : <div className="imessage-links">
      {(['full-disk-access', 'automation'] as const).map(pane => <div key={pane}>
        {link(pane)}<span>{privacyPanes[pane].description}</span>
      </div>)}
    </div>}
    {failed && <p role="alert" className="settings-error">无法打开系统设置。请在「系统设置」中搜索「{privacyPanes[failed].label}」。</p>}
  </div>;
}

export function IMessageSettings() {
  const [view, setView] = useState<IMessageView>();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>();
  const [messages, setMessages] = useState<ChatMessage[]>();
  const [chatId, setChatId] = useState<string>();
  const [error, setError] = useState('');
  const [operation, setOperation] = useState<'action' | 'refresh'>();
  const busy = !!operation;
  const working = useRef(false);
  const required = error === 'imessage_permission_required' ? 'full-disk-access'
    : error === 'imessage_automation_required' ? 'automation' : undefined;
  const clearPreview = () => {setMessages(undefined); setChatId(undefined);};
  const run = async (work: () => Promise<void>, foreground = true) => {
    if (working.current) return;
    working.current = true;
    setOperation(foreground ? 'action' : 'refresh');
    try {await work();}
    catch (reason) {
      if (foreground) {
        try {setView(await api.imessageSettings());} catch { /* Keep the original error. */ }
      }
      setConversations(undefined);
      clearPreview();
      const code = reason instanceof Error ? reason.message : '';
      setError(code || 'imessage_unavailable');
    } finally {
      working.current = false;
      setOperation(undefined);
    }
  };
  const load = async () => {
    const next = await api.imessageSettings();
    setView(next);
    if (!next.supported || next.phase !== 'connected' || !next.revision) {
      setConversations(undefined);
      clearPreview();
      // No permission was checked. Keep the guidance until the user retries.
      return;
    }
    const result = await api.teams();
    setRooms(result.rooms.filter(room => (room.kind === 'direct' || room.kind === 'assistant') && room.botId));
    const listed = await api.controlIMessage({action: 'conversations', revision: next.revision});
    if ('conversations' in listed) {
      setConversations(listed.conversations);
      setError('');
    }
  };
  useEffect(() => {
    // Returning from System Settings may refresh an existing connection, never
    // initiate a new one, grant a member access or replay a send.
    const refresh = () => {void run(load, false);};
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const change = (input: {action: 'connect'} | {action: 'disconnect'} | {action: 'scope'; scope: Scope | null}) => {
    if (!view?.supported || (input.action !== 'connect' && !view.revision)) return;
    return run(async () => {
      const next = await api.controlIMessage(input.action === 'connect' ? input : {...input, revision: view.revision});
      if ('phase' in next) setView(next);
      clearPreview();
      setError('');
      await load();
    });
  };
  const openChat = (id: string) => {
    if (!view?.revision) return;
    return run(async () => {
      const result = await api.controlIMessage({action: 'messages', revision: view.revision, chatId: id});
      if ('messages' in result) {setChatId(id); setMessages(result.messages); setError('');}
    });
  };
  const selected = conversations?.find(conversation => conversation.chatId === chatId);
  return <section className="settings-block">
    <h2>iMessage</h2>
    <p className="settings-description">连接后，你指定的私聊成员可以读取最近的 iMessage 会话和消息。每次发送前，你都需要确认收件人和完整正文。</p>
    {error && !required && <p className="settings-error" role="alert">{explain(error)}</p>}
    {view?.supported === false && <p role="status">{unavailable[view.reason ?? 'other']}</p>}
    {!view && !error && <p role="status">正在查看 iMessage 连接状态…</p>}
    {view?.supported && <>
      <IMessagePermissions key={required ?? 'links'} required={required} busy={busy}/>
      <div className="settings-row imessage-connection">
        <div><strong>{view.phase !== 'connected' ? '未连接' : required ? '需要授权' : '已连接'}</strong>
          <p className="settings-description">{view.phase === 'connected'
            ? error ? '暂时无法读取最近会话。' : '选择一个私聊后，该成员可以读取最近会话。'
            : required ? '设置完成后，点击「重新连接」。' : '请先在这台 Mac 的「信息」中登录 iMessage。'}</p>
        </div>
        <div className="imessage-buttons">
          {view.phase === 'connected' && error &&
            <button type="button" className="secondary" disabled={busy} onClick={() => void run(load)}>重新读取</button>}
          <button type="button" className="secondary" disabled={busy} onClick={() => void change(view.phase === 'connected'
            ? {action: 'disconnect'} : {action: 'connect'})}>{view.phase === 'connected' ? '断开连接' : required ? '重新连接' : '连接 iMessage'}</button>
        </div>
      </div>
      {view.phase === 'connected' && conversations && <>
        <label>允许读取的会话
          <select aria-label="允许读取 iMessage 的会话" disabled={busy || !view.revision} value={view.scope?.roomId ?? ''} onChange={event => {
            const room = rooms.find(room => room.roomId === event.target.value);
            void change({action: 'scope', scope: room?.botId ? {botId: room.botId, roomId: room.roomId} : null});
          }}>
            <option value="">无</option>
            {view.scope && !rooms.some(room => room.roomId === view.scope?.roomId) &&
              <option value={view.scope.roomId}>原会话（当前不可选）</option>}
            {rooms.map(room => <option key={room.roomId} value={room.roomId}>{room.title}</option>)}
          </select>
        </label>
        <h3>最近会话</h3>
        {conversations.length === 0 && <p className="settings-description">还没有可读取的 iMessage 会话。</p>}
        {conversations.map(conversation => <button type="button" key={conversation.chatId} className="settings-member" disabled={busy}
          aria-pressed={conversation.chatId === chatId} onClick={() => void openChat(conversation.chatId)}>
          <span><strong>{conversation.title}</strong><small>{conversation.handles.join('、') || 'iMessage'}</small></span>
        </button>)}
        {selected && messages && <article className="integration-card">
          <h3>{selected.title}</h3>
          {!messages.length && <p className="settings-description">这个会话里还没有可显示的消息。</p>}
          {messages.map(message => <div key={message.id}>
            <small>{message.sender}{message.at ? ' · ' + new Date(message.at).toLocaleString() : ''}</small>
            <div className="mail-preview-body">{message.textUnavailable ? '这条消息的正文无法从本地记录读取。' : message.text}{message.truncated ? '…' : ''}</div>
          </div>)}
        </article>}
      </>}
      {operation === 'action' && <p role="status">正在处理 iMessage…</p>}
    </>}
  </section>;
}
