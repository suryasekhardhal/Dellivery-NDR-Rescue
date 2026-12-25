export function needsAttention(c, lastWriteStatus, now = Date.now()) {
  if (c.state !== 'open') return false;
  if (c.misses >= 2 || lastWriteStatus === 'failed') return true;

  const reminder = [...c.timeline].reverse().find(event => event.type === 'reminder');
  if (!reminder) return false;

  const reminderAt = Date.parse(reminder.at);
  const reminderMs = +process.env.REMINDER_MS || 30 * 60_000;
  if (!Number.isFinite(reminderAt) || now - reminderAt <= reminderMs) return false;

  const latestCustomerReply = (c.messages || []).reduce((latest, message, index) => {
    if (message.from !== 'customer') return latest;
    const repliedAt = Date.parse(c.messageTimestamps?.[index] || '');
    return Number.isFinite(repliedAt) && (latest === null || repliedAt > latest)
      ? repliedAt
      : latest;
  }, null);
  return latestCustomerReply === null || latestCustomerReply <= reminderAt;
}
