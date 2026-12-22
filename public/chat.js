const startForm = document.querySelector('#start-form');
const messageForm = document.querySelector('#message-form');
const setup = document.querySelector('#setup');
const chatPanel = document.querySelector('#chat-panel');
const messageList = document.querySelector('#messages');
const errorBox = document.querySelector('#chat-error');
let conversationId;

function showMessages(messages) {
  for (const message of messages) {
    const bubble = document.createElement('p');
    bubble.className = `bubble ${message.from === 'customer' ? 'outgoing' : 'incoming'}`;
    bubble.textContent = message.text;
    messageList.append(bubble);
  }
  messageList.scrollTop = messageList.scrollHeight;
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

startForm.addEventListener('submit', async event => {
  event.preventDefault();
  errorBox.textContent = '';
  const form = new FormData(startForm);
  try {
    const data = await postJson('/api/eval/conversations', {
      awb: form.get('awb'),
      tms_api_key: form.get('key')
    });
    conversationId = data.conversation_id;
    document.querySelector('#chat-context').textContent = `Shipment ${form.get('awb')}`;
    setup.classList.add('hidden');
    chatPanel.classList.remove('hidden');
    showMessages(data.messages);
  } catch (error) {
    errorBox.textContent = error.message;
  }
});

messageForm.addEventListener('submit', async event => {
  event.preventDefault();
  const input = messageForm.elements.text;
  const text = input.value.trim();
  if (!text || !conversationId) return;
  showMessages([{ from: 'customer', text }]);
  input.value = '';
  try {
    const data = await postJson(`/api/eval/conversations/${conversationId}/messages`, { text });
    showMessages(data.messages);
  } catch (error) {
    errorBox.textContent = error.message;
  }
});
