export class RuleError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const error = (code, message) => { throw new RuleError(code, message); };
const amount = (value) => {
  if (!Number.isSafeInteger(value) || value < 0) error('INVALID_AMOUNT', '금액은 0 이상의 정수 원으로 입력하세요.');
  return value;
};

export function createEstimate() {
  return {
    projectId: 'P-001',
    baseline: { version: 1, amount: 1200000 },
    requests: [{ id: 'CR-01', description: '관리자 화면에 CSV 내보내기 추가', revisions: [
      { version: 1, amount: 180000, days: 2, status: '검토 중' }
    ] }],
    receipts: []
  };
}

function member(actor, state, role) {
  if (actor.projectId !== state.projectId || actor.role !== role || !actor.id) {
    error('FORBIDDEN', '이 프로젝트에서 요청한 작업을 수행할 권한이 없습니다.');
  }
}

function findRequest(state, id) {
  const r = state.requests.find((entry) => entry.id === id);
  if (!r) error('UNKNOWN_REQUEST', '요청을 찾을 수 없습니다.');
  return r;
}

export function revise(state, actor, { requestId, extraAmount, days }) {
  member(actor, state, 'developer');
  const before = findRequest(state, requestId).revisions.at(-1);
  if (before.status !== '검토 중') error('ALREADY_DECIDED', '결정이 끝난 변경안은 새로 제시할 수 없습니다.');
  amount(extraAmount);
  if (!Number.isSafeInteger(days) || days < 0) error('INVALID_DAYS', '일정 영향은 0 이상의 정수 일로 입력하세요.');
  const next = structuredClone(state);
  const history = findRequest(next, requestId).revisions;
  history.at(-1).status = '대체됨';
  history.push({ version: before.version + 1, amount: extraAmount, days, status: '검토 중' });
  return next;
}

export function decide(state, actor, { requestId, version, action, key, at }) {
  member(actor, state, 'customer');
  if (!['approve', 'reject'].includes(action) || typeof key !== 'string' || !key.trim() ||
      !Number.isSafeInteger(version) || version < 1 || !Number.isFinite(Date.parse(at))) {
    error('INVALID_DECISION', '결정에 필요한 값이 올바르지 않습니다.');
  }
  const receipt = state.receipts.find((r) => r.actorId === actor.id && r.key === key);
  if (receipt) {
    if (receipt.requestId !== requestId || receipt.version !== version || receipt.action !== action) {
      error('KEY_CONFLICT', '같은 요청 키가 다른 결정에 사용됐습니다.');
    }
    return { state, receipt, replay: true };
  }
  const current = findRequest(state, requestId).revisions.at(-1);
  if (current.version !== version) error('STALE_REVISION', '새 변경안이 있습니다. 최신 개정을 확인하세요.');
  if (current.status !== '검토 중') error('ALREADY_DECIDED', '이미 결정된 변경안입니다.');
  const next = structuredClone(state);
  const status = action === 'approve' ? '승인됨' : '반려됨';
  const result = { actorId: actor.id, key, requestId, version, action, status, at };
  Object.assign(findRequest(next, requestId).revisions.at(-1), { status, decidedBy: actor.id, decidedAt: at });
  next.receipts.push(result);
  return { state: next, receipt: result, replay: false };
}

export function agreedTotal(state) {
  return amount(state.requests.flatMap((r) => r.revisions)
    .filter((v) => v.status === '승인됨').reduce((sum, v) => sum + v.amount, state.baseline.amount));
}
