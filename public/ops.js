const list = document.querySelector('#conversation-list');
const view = document.querySelector('#conversation-view');
const errorBox = document.querySelector('#ops-error');
let selectedId = null;
let loading = false;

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

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function renderList(items) {
  list.replaceChildren();
  document.querySelector('#conversation-count').textContent = String(items.length);
  for (const item of items) {
    const button = node('button', `conversation-row${item.id === selectedId ? ' selected' : ''}`);
    button.type = 'button';
    const top = node('span', 'row-top');
    top.append(node('strong', '', item.awb), node('span', `status status-${item.status}`, item.status));
    button.append(top, node('span', 'row-reason', item.reason || 'Unknown reason'));
    button.append(node('span', 'row-meta', `${item.language} · ${item.updated_at ? new Date(item.updated_at).toLocaleTimeString() : 'New'}`));
    button.addEventListener('click', () => {
      selectedId = item.id;
      void refresh();
    });
    list.append(button);
  }
}

function renderMessages(messages) {
  const messageBox = node('div', 'ops-messages');
  for (const message of messages) {
    const bubble = node('div', `ops-bubble ${message.from}`);
    bubble.append(node('span', 'message-from', message.from), node('p', '', message.text));
    messageBox.append(bubble);
  }
  return messageBox;
}

function renderTimeline(events) {
  const timeline = node('ol', 'timeline');
  for (const event of events) {
    const item = node('li');
    item.append(
      node('span', 'timeline-type', event.type.replaceAll('_', ' ')),
      node('time', '', new Date(event.at).toLocaleString())
    );
    timeline.append(item);
  }
  return timeline;
}

function renderConversation(conversation) {
  view.replaceChildren();
  const heading = node('header', 'detail-heading');
  const title = node('div');
  title.append(node('p', 'eyebrow', conversation.reason), node('h2', '', conversation.awb));
  const actions = node('div', 'detail-actions');
  actions.append(node('span', `status status-${conversation.status}`, conversation.status));
  if (conversation.status !== 'human') {
    const takeover = node('button', 'secondary-button', 'Take over');
    takeover.addEventListener('click', async () => {
      try {
        await postJson(`/api/ops/conversations/${conversation.id}/takeover`);
        await refresh();
      } catch (error) {
        errorBox.textContent = error.message;
      }
    });
    actions.append(takeover);
  }
  heading.append(title, actions);
  const chat = renderMessages(conversation.messages);
  const section = node('section', 'timeline-section');
  section.append(node('h3', '', 'Shipment timeline'), renderTimeline(conversation.timeline));
  view.append(heading, chat, section);
  if (conversation.status === 'human') {
    const form = node('form', 'human-reply');
    const input = node('input');
    input.name = 'text';
    input.placeholder = 'Write a human reply...';
    input.required = true;
    const submit = node('button', '', 'Send reply');
    submit.type = 'submit';
    form.append(input, submit);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      try {
        await postJson(`/api/ops/conversations/${conversation.id}/replies`, { text: input.value });
        await refresh();
      } catch (error) {
        errorBox.textContent = error.message;
      }
    });
    view.append(form);
  }
}

function updateMetrics(metrics) {
  document.querySelector('#metric-contacted').textContent = metrics.contacted;
  document.querySelector('#metric-resolved').textContent = metrics.resolved;
  document.querySelector('#metric-rescued').textContent = `${metrics.rescued_percent}%`;
  document.querySelector('#metric-time').textContent = metrics.average_time_to_resolve_ms === null
    ? '—'
    : `${Math.round(metrics.average_time_to_resolve_ms / 60_000)} min`;
}

async function refresh() {
  if (loading) return;
  loading = true;
  errorBox.textContent = '';
  const params = new URLSearchParams();
  for (const [field, name] of [['status', 'status'], ['reason', 'reason'], ['language', 'language']]) {
    const value = document.querySelector(`#filter-${field}`).value;
    if (value) params.set(name, value);
  }
  try {
    const [data, metrics] = await Promise.all([
      getJson(`/api/ops/conversations?${params}`),
      getJson('/api/ops/metrics')
    ]);
    renderList(data.conversations);
    updateMetrics(metrics);
    if (selectedId) {
      const conversation = await getJson(`/api/ops/conversations/${selectedId}`);
      renderConversation(conversation);
    }
  } catch (error) {
    errorBox.textContent = error.message;
  } finally {
    loading = false;
  }
}

for (const filter of document.querySelectorAll('.filters select')) {
  filter.addEventListener('change', () => void refresh());
}
void refresh();
setInterval(() => void refresh(), 5000);
