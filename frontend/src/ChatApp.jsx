import { useEffect, useRef, useState } from 'react';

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

export default function ChatApp() {
  const [awb, setAwb] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const messageList = useRef(null);

  useEffect(() => {
    if (messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight;
  }, [messages]);

  async function startConversation(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await postJson('/api/eval/conversations', { awb, tms_api_key: apiKey });
      setConversationId(data.conversation_id);
      setMessages(data.messages);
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
    setMessages(previous => [...previous, { from: 'customer', text: message }]);
    setError('');
    setBusy(true);
    try {
      const data = await postJson(`/api/eval/conversations/${conversationId}/messages`, { text: message });
      setMessages(previous => [...previous, ...data.messages]);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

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
            <button type="submit" disabled={busy}>{busy ? 'Starting…' : 'Start conversation'}</button>
          </form>
          <p className="notice" role="status">{error}</p>
          <p className="fine-print">Demo endpoint requires the server to run with EVAL_HOOKS=1.</p>
        </section>
      ) : (
        <section className="chat-panel" aria-live="polite">
          <div className="chat-context">Shipment {awb}</div>
          <div className="message-list" ref={messageList}>
            {messages.map((message, index) => (
              <p className={`bubble ${message.from === 'customer' ? 'outgoing' : 'incoming'}`} key={index}>
                {message.text}
              </p>
            ))}
          </div>
          <p className="notice chat-error" role="status">{error}</p>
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
        </section>
      )}
    </main>
  );
}
