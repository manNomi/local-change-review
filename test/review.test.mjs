import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, rm, appendFile, readdir, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {register, execute, status, review} from '../src/store.mjs';
import {serve} from '../src/server.mjs';

const child = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const input = {id:'D-01',requirement:'FR-06',title:'이전 개정 승인 차단',reason:'최신 개정에서만 승인합니다.',files:['sample.mjs']};
async function fixture(t, script = 'console.log("passed");') {
  const root = await mkdtemp(path.join(tmpdir(), 'change-review-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(path.join(root,'sample.mjs'),script);
  await writeFile(path.join(root,'review.config.json'),JSON.stringify({checks:{unit:['node','sample.mjs']},timeoutMs:2000}));
  await register(root,input);
  return root;
}
const approval = token => ({token,action:'approve',reviewer:'AI 테스트',note:'시험 데이터 승인'});

test('CLI 진입점으로 등록과 실제 검사 및 로그 조회', async t=>{
  const root = await fixture(t);
  await child(process.execPath,[cli,'add','D-02','FR-07','기록 보존','기록을 유지합니다.','sample.mjs'],{cwd:root});
  await child(process.execPath,[cli,'run','D-02','unit'],{cwd:root});
  const {stdout} = await child(process.execPath,[cli,'status','D-02'],{cwd:root});
  const result = JSON.parse(stdout);
  assert.equal(result.state,'NEEDS_REVIEW');
  assert.match(result.runs[0].log,/passed/);
  assert.equal(result.requirement,'FR-07');
});

test('누락과 실패 및 보류 후 승인 상태',async t=>{
  const root = await fixture(t,'process.exit(1)');
  let current=await status(root,'D-01');
  assert.equal(current.state,'MISSING');
  await assert.rejects(review(root,'D-01',approval(current.token)),/성공/);
  await execute(root,'D-01','unit');
  current=await status(root,'D-01');
  assert.equal(current.state,'FAILED');
  await assert.rejects(review(root,'D-01',approval(current.token)),/성공/);
  await writeFile(path.join(root,'sample.mjs'),'console.log("passed")');
  await execute(root,'D-01','unit');
  current=await status(root,'D-01');
  await review(root,'D-01',{...approval(current.token),action:'hold'});
  assert.equal((await status(root,'D-01')).state,'HELD');
  await review(root,'D-01',approval(current.token));
  assert.equal((await status(root,'D-01')).state,'READY');
});

test('승인 후 파일 수정과 재실행 및 예전 화면의 승인 차단',async t=>{
  const root = await fixture(t);
  await execute(root,'D-01','unit');
  const initial=await status(root,'D-01');
  await review(root,'D-01',approval(initial.token));
  await appendFile(path.join(root,'sample.mjs'),'\n// changed');
  assert.equal((await status(root,'D-01')).state,'STALE');
  await assert.rejects(review(root,'D-01',approval(initial.token)),/화면이 오래/);
  await execute(root,'D-01','unit');
  assert.equal((await status(root,'D-01')).state,'NEEDS_REVIEW');
  const current=await status(root,'D-01');
  await review(root,'D-01',approval(current.token));
  assert.equal((await status(root,'D-01')).state,'READY');
});

test('변경 이유와 검사 설정 수정으로 이전 승인 무효',async t=>{
  const root=await fixture(t);
  await execute(root,'D-01','unit');
  const initial=await status(root,'D-01');
  await review(root,'D-01',approval(initial.token));
  await register(root,{...input,reason:'새 승인 규칙입니다.'});
  assert.equal((await status(root,'D-01')).state,'MISSING');
  await assert.rejects(review(root,'D-01',approval(initial.token)),/화면이 오래/);
  await execute(root,'D-01','unit');
  await appendFile(path.join(root,'review.config.json'),'\n');
  assert.equal((await status(root,'D-01')).state,'STALE');
});

test('여러 필수 검사 중 하나라도 빠지면 승인 불가',async t=>{
  const root=await fixture(t);
  await writeFile(path.join(root,'review.config.json'),JSON.stringify({checks:{one:['node','sample.mjs'],two:['node','sample.mjs']}}));
  await execute(root,'D-01','one');
  assert.equal((await status(root,'D-01')).state,'MISSING');
  await execute(root,'D-01','two');
  assert.equal((await status(root,'D-01')).state,'NEEDS_REVIEW');
});

test('검사 실행 중 파일 수정은 종료 코드 0이어도 STALE',async t=>{
  const root=await fixture(t,'import {writeFileSync} from "node:fs";writeFileSync("generated.txt","changed");');
  const run=await execute(root,'D-01','unit');
  assert.equal(run.code,0);
  assert.notEqual(run.before,run.after);
  assert.equal((await status(root,'D-01')).state,'STALE');
});

test('검사 제한 시간과 실행 파일 오류는 성공으로 기록하지 않음',async t=>{
  const root=await fixture(t,'setInterval(()=>{},1000)');
  await writeFile(path.join(root,'review.config.json'),JSON.stringify({checks:{unit:['node','sample.mjs']},timeoutMs:100}));
  const run=await execute(root,'D-01','unit');
  assert.ok(run.error);
  assert.equal((await status(root,'D-01')).state,'FAILED');
  await writeFile(path.join(root,'review.config.json'),JSON.stringify({checks:{unit:['/nonexistent-change-review-command']}}));
  const missing=await execute(root,'D-01','unit');
  assert.ok(missing.error);
  assert.equal((await status(root,'D-01')).state,'FAILED');
});

test('동시 등록은 기존 기록을 덮어쓰지 않음',async t=>{
  const root=await fixture(t);
  await Promise.all(['D-02','D-03'].map(id=>child(process.execPath,[cli,'add',id,'FR-06','병렬 등록','등록 기록 보존','sample.mjs'],{cwd:root})));
  for (const id of ['D-01','D-02','D-03']) assert.equal((await status(root,id)).id,id);
  const files=await readdir(path.join(root,'.review'));
  assert.ok(!files.includes('lock'));
  assert.ok(!files.some(file=>file.endsWith('.tmp')));
});

test('관련 파일 누락과 프로젝트 밖 심볼릭 링크 차단',async t=>{
  const root=await fixture(t);
  await assert.rejects(register(root,{...input,files:['missing.mjs']}),/찾을 수/);
  await symlink('/etc/hosts',path.join(root,'linked'));
  await assert.rejects(status(root,'D-01'),/심볼릭 링크/);
});

test('HTML 경로와 Origin 및 토큰 보호와 저장 후 재조회',async t=>{
  const root=await fixture(t);
  await execute(root,'D-01','unit');
  const server=await serve(root);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const html=await (await fetch(origin)).text();
  const token=html.match(/const csrf = '([a-f0-9]+)'/)[1];
  const [current]=await (await fetch(origin+'/api/decisions')).json();
  const send=(headers,body)=>fetch(origin+'/api/review',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  assert.equal((await send({}, {id:'D-01',...approval(current.token)})).status,403);
  assert.equal((await fetch(origin+'/src/store.mjs')).status,404);
  assert.equal((await send({Origin:origin,'X-Review-Token':token},{id:'D-01',...approval(current.token)})).status,200);
  assert.equal((await (await fetch(origin+'/api/decisions')).json())[0].state,'READY');
  await appendFile(path.join(root,'sample.mjs'),'\n// newer');
  assert.equal((await send({Origin:origin,'X-Review-Token':token},{id:'D-01',...approval(current.token)})).status,400);
  assert.equal((await (await fetch(origin+'/api/decisions')).json())[0].state,'STALE');
});

test('기록의 파일 해시가 같아도 실제 실행한 설정이 다르면 승인 차단',async t=>{
  const root=await fixture(t);
  await execute(root,'D-01','unit');
  await writeFile(path.join(root,'review.config.json'),JSON.stringify({checks:{unit:['node','--eval','process.exit(1)']},timeoutMs:2000}));
  const current=await status(root,'D-01');
  const statePath=path.join(root,'.review','state.json');
  const state=JSON.parse(await readFile(statePath,'utf8'));
  // 재현한 구버전 경합 기록은 현재 파일 해시와 다른 설정의 성공 명령을 함께 갖습니다.
  const run=state.decisions[0].runs[0];
  run.before=run.after=current.snapshot;
  await writeFile(statePath,JSON.stringify(state));
  const mismatched=await status(root,'D-01');
  assert.equal(mismatched.state,'STALE');
  await assert.rejects(review(root,'D-01',approval(mismatched.token)),/성공/);
});

test('검사 뒤 스냅숏 수집이 실패해도 실제 로그와 종료 코드를 보존',async t=>{
  const root=await fixture(t,'import {symlinkSync} from "node:fs";console.log("before snapshot error");symlinkSync("sample.mjs","generated-link");process.exit(1);');
  const run=await execute(root,'D-01','unit');
  assert.equal(run.code,1);
  assert.equal(run.consistent,false);
  assert.match(run.error,/심볼릭 링크/);
  assert.match(await readFile(path.join(root,'.review','logs',run.id+'.txt'),'utf8'),/before snapshot error/);
  const state=JSON.parse(await readFile(path.join(root,'.review','state.json'),'utf8'));
  assert.equal(state.decisions[0].runs.length,1);
});
