import { useCallback, useEffect, useRef, useState } from 'react';

async function getJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function postJson(url, body = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function ConversationList({ conversations, selectedId, onSelect }) {
  if (conversations.length === 0) {
    return <p className="list-empty">No conversations match these filters.</p>;
  }
  return (
    <div className="conversation-list">
      {conversations.map(conversation => (
        <button
          className={`conversation-row${conversation.id === selectedId ? ' selected' : ''}`}
          key={conversation.id}
          type="button"
          onClick={() => onSelect(conversation.id)}
        >
          <span className="row-top">
            <strong>{conversation.awb}</strong>
            <span className={`status status-${conversation.status}`}>{conversation.status_label}</span>
            {conversation.needs_attention && <span className="attention-stamp">Needs attention</span>}
          </span>
          <span className="row-reason">{conversation.reason || 'Unknown reason'}</span>
          <span className="row-meta">
            {conversation.language} · {conversation.updated_at ? new Date(conversation.updated_at).toLocaleTimeString() : 'New'}
          </span>
        </button>
      ))}
    </div>
  );
}

function ConversationDetail({ conversation, onTakeover, onHandback, onReply }) {
  const [reply, setReply] = useState('');
  if (!conversation) {
    return (
      <div className="empty-state">
        <span className="empty-icon">↗</span>
        <h2>Select a conversation</h2>
        <p>Choose an item from the inbox to review its chat and timeline.</p>
      </div>
    );
  }

  async function submitReply(event) {
    event.preventDefault();
    const value = reply.trim();
    if (!value) return;
    if (await onReply(value)) setReply('');
  }

  return (
    <>
      <header className="detail-heading">
        <div>
          <p className="eyebrow">{conversation.reason}</p>
          <h2>{conversation.awb}</h2>
        </div>
        <div className="detail-actions">
          <span className={`status status-${conversation.status}`}>{conversation.status_label}</span>
          {conversation.customer_chat_url && (
            <a className="secondary-button" href={conversation.customer_chat_url}>Open as customer</a>
          )}
          {conversation.status === 'human' ? (
            <button className="secondary-button" type="button" onClick={onHandback}>
              Hand back to agent
            </button>
          ) : !['optout', 'queued'].includes(conversation.status) && (
            <button className="secondary-button" type="button" onClick={onTakeover}>Take over</button>
          )}
        </div>
      </header>
      <section className="detail-facts" aria-label="Conversation details">
        <p><strong>Brand</strong><span>{conversation.brand || 'Unknown'}</span></p>
        <p>
          <strong>Allowed actions</strong>
          <span>{conversation.allowed_actions?.join(', ') || 'None'} · STOP always allowed</span>
        </p>
        <p><strong>Misses</strong><span>{conversation.misses}</span></p>
        <p><strong>Pending proposal</strong><span>{conversation.pending_proposal || 'None'}</span></p>
        <p>
          <strong>Last TMS write</strong>
          <span>
            {conversation.last_write
              ? `${conversation.last_write.action}: ${conversation.last_write.status}`
              : 'No writes'}
          </span>
        </p>
      </section>
      <div className="ops-messages">
        {conversation.messages.map((message, index) => (
          <div className={`ops-bubble ${message.from}`} key={index}>
            <span className="message-from">{message.from}</span>
            <p>{message.text}</p>
          </div>
        ))}
      </div>
      <section className="timeline-section">
        <h3>Shipment timeline</h3>
        <ol className="timeline">
          {conversation.timeline.map((event, index) => (
            <li key={`${event.at}-${index}`}>
              <span className="timeline-type">
                {event.trigger || event.type.replaceAll('_', ' ')}
              </span>
              <time>{new Date(event.at).toLocaleString()}</time>
            </li>
          ))}
        </ol>
      </section>
      {conversation.status === 'human' && (
        <form className="human-reply" onSubmit={submitReply}>
          <input
            value={reply}
            onChange={event => setReply(event.target.value)}
            placeholder="Write a human reply..."
            required
          />
          <button type="submit">Send reply</button>
        </form>
      )}
    </>
  );
}

export default function OpsApp() {
  const [filters, setFilters] = useState({
    status: '', reason: '', language: '', needs_attention: ''
  });
  const [conversations, setConversations] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const loading = useRef(false);

  const refresh = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    const params = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value)
    );
    try {
      const [listData, nextMetrics, nextDetail] = await Promise.all([
        getJson(`/api/ops/conversations?${params}`),
        getJson('/api/ops/metrics'),
        selectedId ? getJson(`/api/ops/conversations/${selectedId}`) : Promise.resolve(null)
      ]);
      setConversations(listData.conversations);
      setMetrics(nextMetrics);
      setDetail(nextDetail);
      setError('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      loading.current = false;
    }
  }, [filters, selectedId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function takeOver() {
    if (!selectedId) return;
    try {
      await postJson(`/api/ops/conversations/${selectedId}/takeover`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function handBack() {
    if (!selectedId) return;
    try {
      await postJson(`/api/ops/conversations/${selectedId}/handback`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function sendHumanReply(text) {
    if (!selectedId) return;
    try {
      await postJson(`/api/ops/conversations/${selectedId}/replies`, { text });
      await refresh();
      return true;
    } catch (requestError) {
      setError(requestError.message);
      return false;
    }
  }

  function updateFilter(event) {
    const { name, value } = event.target;
    setFilters(current => ({ ...current, [name]: value }));
  }

  return (
    <>
      <header className="ops-topbar">
        <a className="brand-lockup" href="/"><span className="brand-mark">D</span><strong>Dellivery</strong></a>
        <div className="topbar-right"><span className="live-dot" /> Live operations <a href="/">Chat preview</a></div>
      </header>
      <main className="ops-main">
        <section className="page-heading">
          <div><p className="eyebrow">DELIVERY OPERATIONS</p><h1>Rescue desk</h1></div>
          <span className="refresh-label">Refreshes every 5 seconds</span>
        </section>
        <section className="metrics" aria-label="Operations metrics">
          <article><span>Contacted</span><strong>{metrics?.contacted ?? '--'}</strong></article>
          <article><span>Resolved</span><strong>{metrics?.resolved ?? '--'}</strong></article>
          <article><span>Rescued</span><strong>{metrics ? `${metrics.rescued_percent}%` : '--%'}</strong></article>
          <article>
            <span>Avg. time to resolve</span>
            <strong>
              {metrics?.average_time_to_resolve_ms == null
                ? '—'
                : `${Math.round(metrics.average_time_to_resolve_ms / 60_000)} min`}
            </strong>
          </article>
          <article>
            <span>Cost per rescue</span>
            <strong>
              {metrics?.cost_per_rescued_inr == null
                ? '–'
                : `₹${metrics.cost_per_rescued_inr.toFixed(2)}`}
            </strong>
          </article>
          <article>
            <span>RTO cost avoided (est.)</span>
            <strong>
              {metrics?.rto_cost_avoided_inr == null
                ? '–'
                : `₹${metrics.rto_cost_avoided_inr.toFixed(2)}`}
            </strong>
          </article>
        </section>
        <section className="workbench">
          <aside className="inbox">
            <div className="inbox-heading"><h2>Conversations</h2><span>{conversations.length}</span></div>
            <div className="filters">
              <label>
                Attention
                <select name="needs_attention" value={filters.needs_attention} onChange={updateFilter}>
                  <option value="">All conversations</option>
                  <option value="true">Needs attention</option>
                </select>
              </label>
              <label>
                Status
                <select name="status" value={filters.status} onChange={updateFilter}>
                  <option value="">All statuses</option>
                  {['open', 'human', 'queued', 'done', 'handoff', 'optout', 'closed'].map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label>
                Reason
                <select name="reason" value={filters.reason} onChange={updateFilter}>
                  <option value="">All reasons</option>
                  {['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']
                    .map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label>
                Language
                <select name="language" value={filters.language} onChange={updateFilter}>
                  <option value="">All languages</option>
                  {['en', 'hi', 'ta', 'hinglish'].map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
            </div>
            <ConversationList
              conversations={conversations}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </aside>
          <section className="conversation-view">
            <ConversationDetail
              conversation={detail}
              onTakeover={takeOver}
              onHandback={handBack}
              onReply={sendHumanReply}
            />
          </section>
        </section>
        <p className="error-banner" role="status">{error}</p>
      </main>
    </>
  );
}
