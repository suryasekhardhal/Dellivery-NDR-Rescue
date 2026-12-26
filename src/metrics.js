const currency = value => Math.round((value + Number.EPSILON) * 100) / 100;
const businessWriteActions = new Set([
  'reattempt', 'address', 'payment-mode', 'rto', 'opt-out'
]);

export function isResolvedConversation(conversation, hasSuccessfulBusinessWrite = false) {
  return hasSuccessfulBusinessWrite
    || conversation.timeline.some(event =>
      event.type === 'write' && businessWriteActions.has(event.action)
    )
    || conversation.timeline.some(event =>
      event.type === 'turn' && event.state === 'closed'
    );
}

function costRate(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number`);
  }
  return value;
}

export function operationalCostMetrics(conversations, costRows) {
  const rates = {
    outbound_messages: costRate('COST_PER_MESSAGE_INR', 0.35),
    model_calls: costRate('COST_PER_MODEL_CALL_INR', 0),
    tms_writes: costRate('COST_PER_TMS_WRITE_INR', 0)
  };
  const costsByConversation = new Map(costRows.map(row => [row.conversation_id, row]));
  const counts = { outbound_messages: 0, model_calls: 0, tms_writes: 0 };
  let rescued = 0;

  for (const conversation of conversations) {
    const costs = costsByConversation.get(conversation.id) || {};
    for (const key of Object.keys(counts)) counts[key] += costs[key] || 0;
    const isRescued = !['handoff', 'optout'].includes(conversation.state)
      && conversation.timeline.some(event =>
        event.type === 'write'
        && ['reattempt', 'address', 'payment-mode'].includes(event.action)
      );
    if (isRescued) rescued++;
  }

  const rawBreakdown = {
    outbound_messages_inr: counts.outbound_messages * rates.outbound_messages,
    model_calls_inr: counts.model_calls * rates.model_calls,
    tms_writes_inr: counts.tms_writes * rates.tms_writes
  };
  const breakdown = Object.fromEntries(
    Object.entries(rawBreakdown).map(([key, value]) => [key, currency(value)])
  );
  const totalCost = currency(
    Object.values(rawBreakdown).reduce((sum, value) => sum + value, 0)
  );
  return {
    outbound_messages: counts.outbound_messages,
    model_calls: counts.model_calls,
    tms_writes: counts.tms_writes,
    cost_breakdown_inr: breakdown,
    total_cost_inr: totalCost,
    rescued,
    cost_per_rescued_inr: rescued ? currency(totalCost / rescued) : null,
    cost_per_conversation_inr: conversations.length
      ? currency(totalCost / conversations.length)
      : null,
    rto_cost_avoided_inr: currency(
      rescued * costRate('RTO_COST_INR', 175)
    )
  };
}
