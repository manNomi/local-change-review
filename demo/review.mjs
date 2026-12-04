import {execute, list, register, status} from '../src/store.mjs';

const root = process.cwd();
const examples = [
  {id: 'D-01', requirement: 'FR-06', title: '예전 견적의 승인 차단',
    reason: '고객이 견적을 열어 둔 사이 금액이 바뀌면 새 견적을 다시 확인해야 합니다.'},
  {id: 'D-02', requirement: 'FR-08', title: '추가 금액의 중복 반영 방지',
    reason: '승인은 저장됐는데 응답만 끊겨 다시 누르더라도 추가 금액은 한 번만 더해야 합니다.'}
];
const previous = await list(root);
for (const example of examples) {
  const files = ['demo/estimate.mjs', 'demo/estimate.test.mjs'];
  const existing = previous.find(item => item.id === example.id);
  if (!existing) await register(root, {...example, files});
  else if (Object.entries(example).some(([key, value]) => existing[key] !== value) ||
      JSON.stringify(existing.files) !== JSON.stringify(files)) {
    throw new Error(example.id + '에 이미 다른 변경이 등록되어 있습니다. 예제는 새 복제본에서 실행하세요.');
  }
  const run = await execute(root, example.id, 'unit');
  const current = await status(root, example.id);
  if (run.code !== 0 || run.error || !run.consistent || current.state !== 'NEEDS_REVIEW') {
    throw new Error(example.id + ' 검사 결과를 확인하세요. ' + current.state);
  }
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== current.commit) {
    throw new Error('현재 커밋과 CI가 검사하기로 한 커밋이 다릅니다.');
  }
  console.log(example.id + '  ' + example.requirement + '  ' + example.title);
  console.log('  ' + run.command.join(' ') + '  /  종료 코드 ' + run.code);
  console.log('  검토 대기');
}
