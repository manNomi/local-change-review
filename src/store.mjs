import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdir, readFile, readdir, lstat, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const excluded = new Set(['.git', '.review', 'node_modules', '.DS_Store']);
const digest = data => createHash('sha256').update(data).digest('hex');
const fail = message => { throw new Error(message); };
const required = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) fail(`${name} 값을 입력하세요.`);
  return value.trim();
};

export async function snapshot(root) {
  const files = [];
  async function walk(relative = '') {
    const names = (await readdir(path.join(root, relative))).sort();
    for (const name of names) {
      if (excluded.has(name)) continue;
      const file = path.join(relative, name);
      const info = await lstat(path.join(root, file));
      if (info.isSymbolicLink()) fail(`심볼릭 링크는 지원하지 않습니다. ${file}`);
      if (info.isDirectory()) await walk(file);
      else if (info.isFile()) files.push({file, hash: digest(await readFile(path.join(root, file)))});
      else fail(`일반 파일이 아닙니다. ${file}`);
    }
  }
  await walk();
  return {hash: digest(JSON.stringify(files)), files};
}

async function lock(root, action) {
  const folder = path.join(root, '.review');
  await mkdir(folder, {recursive: true});
  const lockPath = path.join(folder, 'lock');
  let acquired = false;
  for (let count = 0; count < 100; count++) {
    try { await mkdir(lockPath); acquired = true; break; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    await delay(100);
  }
  if (!acquired) fail('다른 작업이 진행 중입니다. 잠시 뒤 다시 시도하세요.');
  try { return await action(); }
  finally { await rm(lockPath, {recursive: true}); }
}

async function load(root) {
  try { return JSON.parse(await readFile(path.join(root, '.review', 'state.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {decisions: []}; throw error; }
}

async function save(root, state) {
  const target = path.join(root, '.review', 'state.json');
  const temporary = `${target}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(state, null, 2));
  await rename(temporary, target);
}

function decisionOf(state, id) {
  return state.decisions.find(item => item.id === id) || fail('변경 번호를 찾을 수 없습니다.');
}

async function configuration(root) {
  const source = await readFile(path.join(root, 'review.config.json'), 'utf8');
  const config = JSON.parse(source);
  if (!config.checks || Object.keys(config.checks).length === 0) fail('검사 명령을 하나 이상 설정하세요.');
  for (const [name, command] of Object.entries(config.checks)) {
    if (!name || !Array.isArray(command) || !command.length ||
        command.some(arg => typeof arg !== 'string') || !command[0]) fail('검사 명령은 실행 파일과 인자 배열로 입력하세요.');
  }
  const timeout = config.timeoutMs ?? 30000;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300000) fail('검사 제한 시간은 1~300000ms로 설정하세요.');
  return {...config, timeoutMs: timeout, sourceHash: digest(source)};
}

function tokenFor(decision, current, runs) {
  return digest(JSON.stringify({revision: decision.revision, snapshot: current.hash, runs: runs.map(run => run.id)}));
}

async function describe(root, decision, config, current) {
  const checks = Object.keys(config.checks);
  const runs = checks.map(name => [...decision.runs].reverse().find(run => run.check === name && run.revision === decision.revision));
  let state = 'NEEDS_REVIEW';
  if (runs.some(run => !run)) state = 'MISSING';
  else if (runs.some(run => run.consistent !== true || run.configHash !== config.sourceHash ||
      run.before !== current.hash || run.after !== current.hash)) state = 'STALE';
  else if (runs.some(run => run.code !== 0 || run.error)) state = 'FAILED';
  const token = tokenFor(decision, current, runs.filter(Boolean));
  const latest = decision.reviews.at(-1);
  if (state === 'NEEDS_REVIEW' && latest?.token === token) {
    state = latest.action === 'approve' ? 'READY' : 'HELD';
  }
  const logs = await Promise.all(decision.runs.map(async run => ({...run,
    log: await readFile(path.join(root, '.review', 'logs', `${run.id}.txt`), 'utf8')})));
  const commit = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {cwd: root, encoding: 'utf8'});
  return {...decision, runs: logs, state, token, snapshot: current.hash, manifest: current.files,
    commit: commit.status === 0 ? commit.stdout.trim() : '커밋 없음'};
}

export async function register(root, input) {
  return lock(root, async () => {
    const id = required(input.id, '변경 번호');
    if (!/^[A-Za-z0-9_-]+$/.test(id)) fail('변경 번호는 영문과 숫자 및 -와 _를 사용하세요.');
    const requirement = required(input.requirement, '요구 번호');
    const title = required(input.title, '제목');
    const reason = required(input.reason, '변경 이유');
    if (!Array.isArray(input.files) || !input.files.length) fail('관련 파일을 하나 이상 지정하세요.');
    const current = await snapshot(root);
    for (const file of input.files) {
      if (!current.files.some(item => item.file === file)) fail(`관련 파일을 찾을 수 없습니다. ${file}`);
    }
    const state = await load(root);
    const previous = state.decisions.find(item => item.id === id);
    const revision = (previous?.revision ?? 0) + 1;
    const details = {revision, requirement, title, reason, files: input.files, at: new Date().toISOString()};
    if (previous) Object.assign(previous, details, {versions: [...previous.versions, details]});
    else state.decisions.push({id, ...details, versions: [details], runs: [], reviews: []});
    await save(root, state);
    return {id, revision};
  });
}

export async function execute(root, id, check) {
  return lock(root, async () => {
    const state = await load(root);
    const decision = decisionOf(state, id);
    const config = await configuration(root);
    if (!Object.hasOwn(config.checks, check)) fail('설정에 있는 검사 이름을 사용하세요.');
    const before = await snapshot(root);
    const [program, ...args] = config.checks[check];
    const executable = program === 'node' ? process.execPath : program;
    const result = spawnSync(executable, args, {cwd: root, encoding: 'utf8', timeout: config.timeoutMs,
      maxBuffer: 1024 * 1024, shell: false});
    let after = null;
    let snapshotError = null;
    try { after = await snapshot(root); }
    catch (error) { snapshotError = error.message; }
    const consistent = before.hash === after?.hash &&
      before.files.find(item => item.file === 'review.config.json')?.hash === config.sourceHash &&
      after.files.find(item => item.file === 'review.config.json')?.hash === config.sourceHash;
    const run = {id: randomUUID(), revision: decision.revision, check,
      command: config.checks[check], configHash: config.sourceHash, consistent,
      before: before.hash, after: after?.hash ?? null, node: process.version, platform: process.platform,
      code: result.status, error: [result.error?.message, result.signal, snapshotError].filter(Boolean).join('\n') || null,
      at: new Date().toISOString()};
    await mkdir(path.join(root, '.review', 'logs'), {recursive: true});
    await writeFile(path.join(root, '.review', 'logs', `${run.id}.txt`),
      `${result.stdout || ''}${result.stderr || ''}${run.error ? `\n${run.error}` : ''}`);
    decision.runs.push(run);
    await save(root, state);
    return run;
  });
}

export async function list(root) {
  return lock(root, async () => {
    const state = await load(root);
    const config = await configuration(root);
    const current = await snapshot(root);
    return Promise.all(state.decisions.map(decision => describe(root, decision, config, current)));
  });
}

export async function status(root, id) {
  const decisions = await list(root);
  return decisions.find(item => item.id === id) || fail('변경 번호를 찾을 수 없습니다.');
}

export async function review(root, id, input) {
  return lock(root, async () => {
    const state = await load(root);
    const decision = decisionOf(state, id);
    const config = await configuration(root);
    const current = await snapshot(root);
    const view = await describe(root, decision, config, current);
    if (input.token !== view.token) fail('화면이 오래되었습니다. 새로고침한 뒤 다시 확인하세요.');
    if (!['approve', 'hold'].includes(input.action)) fail('승인 또는 보류를 선택하세요.');
    if (input.action === 'approve' && !['NEEDS_REVIEW', 'READY', 'HELD'].includes(view.state)) {
      fail('최신 검사가 성공한 뒤 승인하세요.');
    }
    const entry = {token: view.token, snapshot: current.hash, action: input.action,
      reviewer: required(input.reviewer, '검토자'), note: required(input.note, '확인한 내용'),
      at: new Date().toISOString()};
    decision.reviews.push(entry);
    await save(root, state);
    return entry;
  });
}
