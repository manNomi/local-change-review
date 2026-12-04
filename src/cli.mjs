#!/usr/bin/env node
import {register, execute, status} from './store.mjs';
import {serve} from './server.mjs';

const root = process.cwd();
const [command, ...args] = process.argv.slice(2);
try {
  switch (command) {
    case 'add': {
      const [id, requirement, title, reason, ...files] = args;
      console.log(JSON.stringify(await register(root, {id, requirement, title, reason, files}), null, 2));
      break;
    }
    case 'run': {
      if (args.length !== 2) throw new Error('run <변경 번호> <검사 이름>');
      const run = await execute(root, ...args);
      console.log(JSON.stringify(run, null, 2));
      if (run.code !== 0 || run.error || run.consistent !== true) process.exitCode = 1;
      break;
    }
    case 'status': {
      if (args.length !== 1) throw new Error('status <변경 번호>');
      console.log(JSON.stringify(await status(root, args[0]), null, 2));
      break;
    }
    case 'serve': {
      if (args.length) throw new Error('serve는 인자 없이 실행하세요.');
      const server = await serve(root);
      console.log(`검토 화면 http://127.0.0.1:${server.address().port}`);
      break;
    }
    default:
      throw new Error('사용법: node src/cli.mjs add|run|status|serve');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
