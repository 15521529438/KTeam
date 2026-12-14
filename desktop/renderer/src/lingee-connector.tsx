import {useEffect, useState} from 'react';
import {LINGEE_SESSION_AGENT} from '../../../src/session-agent-sources';
import {api, explain, type AgentConnectionSummary} from './api';

function isVisibleLink(link: AgentConnectionSummary) {
  return link.driver === LINGEE_SESSION_AGENT && ['issued', 'candidate', 'confirming', 'connected'].includes(link.status);
}

function connectionStatus(link: AgentConnectionSummary) {
  if (link.status === 'issued') return '等待在终端运行命令';
  if (link.status === 'candidate') return '等待确认接入';
  if (link.status === 'confirming') return '正在确认接入';
  if (link.receiving === undefined) return '已连接';
  return link.receiving ? '已连接 · 近期有收件请求' : '已连接 · 等待接收';
}

interface RowProps {
  connections: AgentConnectionSummary[];
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onOpen: (id?: string) => void;
}

export function LingeeConnectorRow({connections, loading, error, onRefresh, onOpen}: RowProps) {
  const [selected, setSelected] = useState<string>();
  const links = error ? [] : connections.filter(isVisibleLink);
  const current = links.find(link => link.id === selected) ?? links.find(link => link.status === 'connected') ?? links[0];
  const action = current?.status === 'connected' ? '查看接收方式' : '继续接入';
  return <div className="settings-row enterprise-row">
    <span>
      <strong>Lingee CLI（灵基）</strong>
      {error ? <small role="alert">{error}</small> :
        <small role="status">{current ? connectionStatus(current) : loading ? '正在读取连接…' : '未连接'}</small>}
      {links.length > 1 ? <select aria-label="切换灵基会话" value={current?.id} onChange={event => setSelected(event.target.value)}>
        {links.map((link, index) => <option key={link.id} value={link.id}>{index + 1}. {link.name} · {link.status === 'connected' ? '已连接' : '待接入'}</option>)}
      </select> : current && <small>会话 · {current.name}</small>}
    </span>
    <div className="enterprise-actions">
      {current ? <button className="secondary" aria-label={action+' '+current.name} onClick={() => onOpen(current.id)}>{action}</button> :
        !error && !loading && <button className="secondary" aria-label="连接 Lingee CLI" onClick={() => onOpen()}>连接</button>}
      <button className="secondary" aria-label="刷新 Lingee CLI" disabled={loading} onClick={onRefresh}>{loading ? '刷新中…' : '刷新'}</button>
      {current && <button className="secondary" onClick={() => onOpen()}>添加会话</button>}
    </div>
  </div>;
}

export function useLingeeConnections(paused: boolean) {
  const [connections, setConnections] = useState<AgentConnectionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (paused) return;
    let disposed = false, reading = false;
    let timer: number | undefined;
    async function read() {
      if (document.hidden || reading) return;
      window.clearTimeout(timer);
      reading = true;
      try {
        const result = await api.agentConnections();
        if (disposed) return;
        setConnections(result.connections);
        setError('');
        // The host's 15-second receipt signal changes independently of the link revision.
        if (result.connections.some(isVisibleLink)) timer = window.setTimeout(read, 5000);
      } catch (e) {
        if (!disposed) setError(explain(e) || '连接状态读取失败，请刷新重试。');
      } finally {
        reading = false;
        if (!disposed) setLoading(false);
      }
    }
    void read();
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [paused, generation]);

  return {connections, loading, error, onRefresh: () => {setLoading(true); setGeneration(n => n + 1);}};
}
