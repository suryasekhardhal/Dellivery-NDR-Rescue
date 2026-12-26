const sensitiveFields = /address|landmark|line1|phone|pin|text|message|utterance|content|name/i;
const phonePattern = /(?<!\d)\+?\d(?:[\s().-]*\d){9,14}(?!\d)/g;
const pincodePattern = /(?<!\d)\d{5,7}(?!\d)/g;
const safeValues = {
  action: /^(reattempt|address|payment-mode|prepaid|rto|opt-out)$/,
  error: /^(TMS status \d{3}|request timed out|request failed)$/,
  proposed: /^(reattempt|address|payment-mode|prepaid|rto|opt-out)$/,
  reason: /^[A-Z_]{1,64}$/,
  state: /^(open|human|done|optout|handoff|closed|queued)$/,
  trigger: /^(customer STOP|TMS shipment opted_out|customer opt-out record|opted out via [A-Za-z0-9._-]{1,128})$/,
  why: /^(no reply|brand action not allowed)$/
};

export function maskSensitiveText(value) {
  return String(value)
    .replace(phonePattern, '[PHONE]')
    .replace(pincodePattern, '[PINCODE]');
}

export function sanitizeLogData(value, field = '') {
  if (sensitiveFields.test(field)) return '[REDACTED]';
  if (typeof value === 'string') {
    if (!safeValues[field]?.test(value)) return '[REDACTED]';
    return maskSensitiveText(value);
  }
  if (Array.isArray(value)) return value.map(item => sanitizeLogData(item, field));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, sanitizeLogData(item, key)]
    ));
  }
  return value;
}

export function safeErrorSummary(error) {
  if (Number.isInteger(error?.status)) return `TMS status ${error.status}`;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'request timed out';
  return 'request failed';
}

export function logError(context, error) {
  console.error(context, safeErrorSummary(error));
}
