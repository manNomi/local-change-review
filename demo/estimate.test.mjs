import test from 'node:test';
import assert from 'node:assert/strict';
import { createEstimate, revise, decide, agreedTotal } from './estimate.mjs';

const customer = { id: 'C-01', projectId: 'P-001', role: 'customer' };
const developer = { id: 'D-01', projectId: 'P-001', role: 'developer' };
const input = { requestId: 'CR-01', version: 1, action: 'approve', key: 'K1', at: '2026-11-09T10:00:00Z' };

test('T01 FR-05 새 개정이 이전 개정을 대체하고 원문을 보존한다', () => {
  const original = createEstimate();
  const next = revise(original, developer, { requestId: 'CR-01', extraAmount: 210000, days: 3 });
  assert.deepEqual(next.requests[0].revisions, [
    { version: 1, amount: 180000, days: 2, status: '대체됨' },
    { version: 2, amount: 210000, days: 3, status: '검토 중' }
  ]);
  assert.equal(original.requests[0].revisions[0].status, '검토 중');
  assert.equal(agreedTotal(next), 1200000);
});

test('T02 FR-06 이전 개정에서 누른 승인은 반영하지 않는다', () => {
  const current = revise(createEstimate(), developer, { requestId: 'CR-01', extraAmount: 210000, days: 3 });
  assert.throws(() => decide(current, customer, input), { code: 'STALE_REVISION' });
  assert.equal(current.receipts.length, 0);
  assert.equal(agreedTotal(current), 1200000);
});

test('T03 FR-06 FR-08 현재 변경안을 승인하면 추가 금액이 한 번 반영된다', () => {
  const initial = createEstimate();
  const { state, receipt } = decide(initial, customer, input);
  assert.deepEqual([receipt.status, receipt.actorId, receipt.at], ['승인됨', customer.id, input.at]);
  assert.equal(agreedTotal(state), 1380000);
  assert.equal(agreedTotal(initial), 1200000);
});

test('T04 FR-06 FR-08 응답 유실로 재요청해도 합계와 결정 기록이 늘지 않는다', () => {
  const { state, receipt } = decide(createEstimate(), customer, input);
  const retry = decide(state, customer, { ...input, at: '2026-11-09T10:01:00Z' });
  assert.equal(retry.replay, true);
  assert.deepEqual(retry.receipt, receipt);
  assert.equal(retry.state.receipts.length, 1);
  assert.equal(agreedTotal(retry.state), 1380000);
});

test('T05 FR-06 승인 후 다른 키로 반려해도 처음 결정이 유지된다', () => {
  const { state } = decide(createEstimate(), customer, input);
  assert.throws(() => decide(state, customer, { ...input, action: 'reject', key: 'K2' }), { code: 'ALREADY_DECIDED' });
  assert.equal(state.receipts[0].status, '승인됨');
});

test('T06 FR-08 반려한 추가 금액은 합계에 포함하지 않는다', () => {
  const { state } = decide(createEstimate(), customer, { ...input, action: 'reject' });
  assert.equal(state.requests[0].revisions[0].status, '반려됨');
  assert.equal(agreedTotal(state), 1200000);
});

test('T07 FR-06 같은 키로 승인과 반려를 섞으면 충돌로 거절한다', () => {
  const { state } = decide(createEstimate(), customer, input);
  assert.throws(() => decide(state, customer, { ...input, action: 'reject' }), { code: 'KEY_CONFLICT' });
});

test('T08 NFR 역할과 프로젝트가 맞지 않으면 결정할 수 없다', () => {
  const state = createEstimate();
  assert.throws(() => decide(state, developer, input), { code: 'FORBIDDEN' });
  assert.throws(() => decide(state, { ...customer, projectId: 'P-002' }, input), { code: 'FORBIDDEN' });
  assert.equal(state.receipts.length, 0);
});

test('T09 FR-05 잘못된 금액으로는 개정을 발행할 수 없다', () => {
  assert.throws(() => revise(createEstimate(), developer, { requestId: 'CR-01', extraAmount: -1, days: 2 }), { code: 'INVALID_AMOUNT' });
});
