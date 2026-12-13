import {useEffect, useRef, useState} from 'react';
import {
  imessageErrors, type ChatMessage, type Conversation, type IMessageView, type Scope,
} from '../../../src/service/imessage/contract';
import {api, explain, type Room} from './api';

const unavailable: Record<NonNullable<IMessageView['reason']>, string> = {
  windows: 'Windows 不能连接本机 iMessage。请在可使用本机「信息」的 Mac 上连接。',
  'mac-without-messages': '这台 Mac 无法使用本机「信息」，不能连接 iMessage。',
  other: imessageErrors.imessage_unsupported,
};

export function IMessageSettings() {
  const [view, setView] = useState<IMessageView>();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>();
  const [messages, setMessages] = useState<ChatMessage[]>();
  const [chatId, setChatId] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const failure = (reason: unknown) => {
    const code = (reason as Error).message;
    setError(Object.hasOwn(imessageErrors, code) ? imessageErrors[code as keyof typeof imessageErrors] : explain(reason));
  };
  const load = async () => {
    const next = await api.imessageSettings();
    setView(next);
    if (!next.supported) return next;
    const result = await api.teams();
    setRooms(result.rooms.filter(room => (room.kind === 'direct' || room.kind === 'assistant') && room.botId));
    if (next.phase === 'connected' && next.revision) {
      const listed = await api.controlIMessage({action: 'conversations', revision: next.revision});
      if ('conversations' in listed) setConversations(listed.conversations);
    } else setConversations(undefined);
    return next;
  };
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      if (working.current) return;
      void load().catch(reason => {if (alive && !working.current) failure(reason);});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {alive = false; window.removeEventListener('focus', refresh);};
  }, []);
  const change = async (input: {action: 'connect'} | {action: 'disconnect'} | {action: 'scope'; scope: Scope | null}) => {
    if (working.current || !view?.supported || (input.action !== 'connect' && !view.revision)) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await api.controlIMessage(input.action === 'connect' ? input : {...input, revision: view.revision});
      if ('phase' in next) setView(next);
      setMessages(undefined);
      setChatId(undefined);
      working.current = false;
      await load();
    } catch (reason) {
      try {setView(await api.imessageSettings());} catch {}
      failure(reason);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const openChat = async (id: string) => {
    if (!view?.revision || working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api.controlIMessage({action: 'messages', revision: view.revision, chatId: id});
      if ('messages' in result) {setChatId(id); setMessages(result.messages);}
    } catch (reason) {failure(reason);}
    finally {working.current = false; setBusy(false);}
  };
  const selected = conversations?.find(conversation => conversation.chatId === chatId);
  return <section className="settings-block">
    <h2>iMessage</h2>
    <p className="settings-description">连接这台 Mac 上已登录的「信息」。连接后，选定的私聊成员可以读取最近的 iMessage 会话和消息。发送时，审批卡正面会显示收件人和完整正文，每次都要单独批准。</p>
    <p className="settings-description">真机第一次使用要在系统设置 → 隐私与安全性中允许两项权限：完全磁盘访问权限用于读取会话，自动化用于让 KTeam 控制「信息」。自动化测试不会弹出这两次系统确认。</p>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {view?.supported === false && <p role="status">{unavailable[view.reason ?? 'other']}</p>}
    {!view && !error && <p role="status">正在查看 iMessage 连接状态…</p>}
    {view?.supported && <>
      <div className="settings-row">
        <div><strong>{view.phase === 'connected' ? '已连接' : '未连接'}</strong>
          <p className="settings-description">{view.phase === 'connected'
            ? '本机「信息」已登录。选择一个私聊后，该成员可以读取最近会话。'
            : '连接前请确认「信息」已登录 iMessage。'}</p>
        </div>
        <button className="secondary" disabled={busy} onClick={() => void change(view.phase === 'connected'
          ? {action: 'disconnect'} : {action: 'connect'})}>{view.phase === 'connected' ? '断开连接' : '连接 iMessage'}</button>
      </div>
      {view.phase === 'connected' && <>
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
        {!conversations?.length && <p className="settings-description">还没有可读取的 iMessage 会话。</p>}
        {conversations?.map(conversation => <button type="button" key={conversation.chatId} className="settings-member" disabled={busy}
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
      {busy && <p role="status">正在处理 iMessage…</p>}
    </>}
  </section>;
}
