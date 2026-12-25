import { useEffect, useRef, useState } from 'react';

const CHAT_SESSION_KEY = 'dellivery-chat-session';

function clearConversationQuery() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('conversation')) return;
  url.searchParams.delete('conversation');
  window.history.replaceState({}, '', url);
}

function readChatSession() {
  const saved = sessionStorage.getItem(CHAT_SESSION_KEY);
  if (!saved) return null;
  try {
    const session = JSON.parse(saved);
    if (typeof session.conversationId === 'string' && typeof session.awb === 'string') {
      return session;
    }
  } catch {
    sessionStorage.removeItem(CHAT_SESSION_KEY);
    return null;
  }
  sessionStorage.removeItem(CHAT_SESSION_KEY);
  return null;
}

function readInitialChatSession() {
  const conversationId = new URLSearchParams(window.location.search).get('conversation');
  if (conversationId) {
    const session = { conversationId, awb: '' };
    sessionStorage.setItem(CHAT_SESSION_KEY, JSON.stringify(session));
    return session;
  }
  return readChatSession();
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function getJson(url) {
  const response = await fetch(url);
  if (response.status === 404) {
    throw Object.assign(new Error('Unknown conversation'), { status: 404 });
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function mergeMessagesByIndex(existing, incoming) {
  return incoming.map((message, index) => ({ ...existing[index], ...message }));
}

export default function ChatApp() {
  const [savedSession] = useState(readInitialChatSession);
  const [awb, setAwb] = useState(savedSession?.awb || '');
  const [apiKey, setApiKey] = useState('');
  const [reasonCode, setReasonCode] = useState('CUSTOMER_NOT_REACHABLE');
  const [language, setLanguage] = useState('en');
  const [conversationId, setConversationId] = useState(savedSession?.conversationId || null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const messageList = useRef(null);

  useEffect(() => {
    if (messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (!conversationId) return undefined;
    let active = true;
    let loading = false;
    const loadMessages = async () => {
      if (loading) return;
      loading = true;
      try {
        const data = await getJson(`/api/chat/conversations/${conversationId}/messages`);
        if (!Array.isArray(data.messages)) throw new Error('Invalid conversation history');
        if (active) {
          setMessages(previous => mergeMessagesByIndex(previous, data.messages));
          if (data.awb) {
            setAwb(data.awb);
            sessionStorage.setItem(CHAT_SESSION_KEY, JSON.stringify({ conversationId, awb: data.awb }));
          }
          setError('');
        }
      } catch (requestError) {
        if (active && requestError.status === 404) {
          sessionStorage.removeItem(CHAT_SESSION_KEY);
          clearConversationQuery();
          setConversationId(null);
          setMessages([]);
          setAwb('');
          setError('');
        } else if (active) setError(requestError.message);
      } finally {
        loading = false;
      }
    };
    loadMessages();
    const interval = setInterval(loadMessages, 3000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [conversationId]);

  async function startConversation(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await postJson('/api/eval/conversations', { awb, tms_api_key: apiKey });
      sessionStorage.setItem(CHAT_SESSION_KEY, JSON.stringify({
        conversationId: data.conversation_id,
        awb
      }));
      setAwb(awb);
      setConversationId(data.conversation_id);
      setMessages([]);
      clearConversationQuery();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function createTestShipment() {
    setError('');
    setBusy(true);
    try {
      const data = await postJson('/api/dev/ndr', {
        tms_api_key: apiKey,
        reason_code: reasonCode,
        language
      });
      setAwb(data.awb);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(event) {
    event.preventDefault();
    const message = text.trim();
    if (!message || !conversationId || busy) return;
    setText('');
    setError('');
    setBusy(true);
    try {
      await postJson(`/api/eval/conversations/${conversationId}/messages`, { text: message });
      const data = await getJson(`/api/chat/conversations/${conversationId}/messages`);
      if (!Array.isArray(data.messages)) throw new Error('Invalid conversation history');
      setMessages(previous => mergeMessagesByIndex(previous, data.messages));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function newConversation() {
    sessionStorage.removeItem(CHAT_SESSION_KEY);
    clearConversationQuery();
    setConversationId(null);
    setAwb('');
    setMessages([]);
    setText('');
    setError('');
  }

  const optedOut = messages.some(message => message.from === 'system');

  return (
    <main className="phone-shell">
      <header className="chat-header">
        <a className="brand-mark" href="/" aria-label="Dellivery home">D</a>
        <div>
          <strong>Dellivery support</strong>
          <span>Delivery rescue assistant</span>
        </div>
        <a className="quiet-link" href="/ops.html">Ops</a>
      </header>
      {!conversationId ? (
        <section className="setup-card">
          <p className="eyebrow">CUSTOMER CHAT PREVIEW</p>
          <h1>Let's get your delivery back on track.</h1>
          <p>Start a demo conversation with a shipment AWB and your TMS API key.</p>
          <form className="stack-form" onSubmit={startConversation}>
            <label>
              Shipment AWB
              <input value={awb} onChange={event => setAwb(event.target.value)} required autoComplete="off" />
            </label>
            <label>
              TMS API key
              <input type="password" value={apiKey} onChange={event => setApiKey(event.target.value)} required autoComplete="off" />
            </label>
            <label>
              Reason code
              <select value={reasonCode} onChange={event => setReasonCode(event.target.value)}>
                <option value="CUSTOMER_NOT_REACHABLE">Customer not reachable</option>
                <option value="COD_NOT_READY">COD not ready</option>
                <option value="CUSTOMER_REFUSED">Customer refused</option>
                <option value="FUTURE_DELIVERY_REQUESTED">Future delivery requested</option>
                <option value="ADDRESS_ISSUE">Address issue</option>
              </select>
            </label>
            <label>
              Language
              <select value={language} onChange={event => setLanguage(event.target.value)}>
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="ta">Tamil</option>
              </select>
            </label>
            <button type="button" disabled={busy || !apiKey.trim()} onClick={createTestShipment}>
              {busy ? 'Working…' : 'Create test shipment'}
            </button>
            <button type="submit" disabled={busy}>{busy ? 'Starting…' : 'Start conversation'}</button>
          </form>
          <p className="notice" role="status">{error}</p>
          <p className="fine-print">Demo endpoint requires the server to run with EVAL_HOOKS=1.</p>
        </section>
      ) : (
        <section className="chat-panel" aria-live="polite">
          <div className="chat-context">
            <span>Shipment {awb}</span>
            <button type="button" className="secondary-button" onClick={newConversation}>
              New conversation
            </button>
          </div>
          <div className="message-list" ref={messageList}>
            {messages.map((message, index) => (
              <p className={`bubble ${message.from === 'customer' ? 'outgoing' : 'incoming'}`} key={index}>
                {message.from === 'human' && <span className="chat-message-from">Dellivery team</span>}
                {message.text}
              </p>
            ))}
          </div>
          <p className="notice chat-error" role="status">{error}</p>
          {!optedOut && (
            <form className="message-form" onSubmit={sendMessage}>
              <label className="sr-only" htmlFor="message-input">Your message</label>
              <input
                id="message-input"
                value={text}
                onChange={event => setText(event.target.value)}
                placeholder="Type a message"
                required
                autoComplete="off"
                disabled={busy}
              />
              <button type="submit" aria-label="Send message" disabled={busy}>Send</button>
            </form>
          )}
        </section>
      )}
    </main>
  );
}
