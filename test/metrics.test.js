import assert from 'node:assert/strict';
import { test } from 'node:test';
import { operationalCostMetrics } from '../src/metrics.js';

function withRates(rates, run) {
  const previous = Object.fromEntries(Object.keys(rates).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(rates)) process.env[key] = String(value);
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('cost metrics include all three cost components and estimate avoided RTO cost', () => {
  withRates({
    COST_PER_MESSAGE_INR: 1,
    COST_PER_MODEL_CALL_INR: 2,
    COST_PER_TMS_WRITE_INR: 3,
    RTO_COST_INR: 175
  }, () => {
    const metrics = operationalCostMetrics([
      { id: 'rescued', state: 'done', timeline: [{ type: 'write', action: 'reattempt' }] }
    ], [{
      conversation_id: 'rescued',
      outbound_messages: 3,
      model_calls: 2,
      tms_writes: 4
    }]);
    assert.equal(metrics.total_cost_inr, 19);
    assert.deepEqual(metrics.cost_breakdown_inr, {
      outbound_messages_inr: 3,
      model_calls_inr: 4,
      tms_writes_inr: 12
    });
    assert.equal(metrics.rescued, 1);
    assert.equal(metrics.cost_per_rescued_inr, 19);
    assert.equal(metrics.cost_per_conversation_inr, 19);
    assert.equal(metrics.rto_cost_avoided_inr, 175);
  });
});

test('cost per rescued shipment is null when there are no rescued conversations', () => {
  const metrics = operationalCostMetrics([
    { id: 'rto', state: 'done', timeline: [{ type: 'write', action: 'rto' }] }
  ], [{ conversation_id: 'rto', outbound_messages: 1, model_calls: 0, tms_writes: 1 }]);
  assert.equal(metrics.rescued, 0);
  assert.equal(metrics.cost_per_rescued_inr, null);
});

test('handoff and opt-out conversations are not rescued', () => {
  const metrics = operationalCostMetrics([
    { id: 'handoff', state: 'handoff', timeline: [{ type: 'write', action: 'reattempt' }] },
    { id: 'optout', state: 'optout', timeline: [{ type: 'write', action: 'address' }] }
  ], []);
  assert.equal(metrics.rescued, 0);
  assert.equal(metrics.cost_per_rescued_inr, null);
});
