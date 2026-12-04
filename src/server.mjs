import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {list, review} from './store.mjs';

export async function serve(root) {
  const token = randomBytes(24).toString('hex');
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const server = http.createServer(async (request, response) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const send = (code, value, type = 'application/json; charset=utf-8') => {
      response.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'"});
      response.end(type.startsWith('application/json') ? JSON.stringify(value) : value);
    };
    if (request.headers.host !== `127.0.0.1:${server.address().port}`) return send(403, {error: '잘못된 호스트입니다.'});
    try {
      if (request.method === 'GET' && request.url === '/') return send(200, html.replace('__TOKEN__', token), 'text/html; charset=utf-8');
      if (request.method === 'GET' && request.url === '/api/decisions') return send(200, await list(root));
      if (request.method !== 'POST' || request.url !== '/api/review') return send(404, {error: '경로를 찾을 수 없습니다.'});
      if (request.headers.origin !== origin || request.headers['x-review-token'] !== token) return send(403, {error: '검토 화면에서 요청하세요.'});
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (Buffer.byteLength(body) > 16000) return send(413, {error: '입력이 너무 깁니다.'});
      }
      const input = JSON.parse(body);
      send(200, await review(root, input.id, input));
    } catch (error) { send(400, {error: error.message}); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}
