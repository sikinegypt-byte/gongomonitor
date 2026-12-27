import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18000 + (process.pid % 2000);
const BASE = `http://127.0.0.1:${PORT}`;
let child;

const notice = (id, extra) => ({
  id, region: '충남', municipalityId: 'a', municipality: 'AA시', title: `공고 ${id}`, noticeNo: '', department: '', date: '2099-01-01', url: 'https://a.kr/', ...extra,
});
const payload = {
  updatedAt: '2099-01-01T00:00:00.000Z',
  updatedAtKst: '2099. 01. 01. 09:00',
  regions: ['충남'],
  keywords: ['비밀낱말'],
  summary: { okMunicipalities: 1, matchedNotices: 1 },
  sources: [{ id: 'a', region: '충남', name: 'AA시', status: 'ok', endpoint: 'https://a.kr/', matchedCount: 1, searchChecked: true, error: '비밀낱말' }],
  notices: [
    notice('2', { matchedKeywords: ['비밀낱말'], viaKeywords: ['비밀낱말'] }),
    notice('1', { matchedKeywords: [] }),
  ],
};
const send = (body, secret = 'test-secret') =>
  fetch(`${BASE}/api/ingest`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` }, body });

before(async () => {
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), INGEST_SECRET: 'test-secret' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error('서버가 켜지지 않음')));
  });
});
after(() => child.kill());

test('비밀값이 틀리거나 모양이 다른 자료는 받지 않는다', async () => {
  assert.equal((await send('{}', 'x')).status, 401);
  assert.equal((await send('{}')).status, 400);
  assert.equal((await send('깨진 글')).status, 400);
  assert.equal((await fetch(`${BASE}/api/snapshot`)).status, 401);
});

test('공개 자료에는 검색어와 검색어에 걸린 표시가 없다', async () => {
  assert.equal((await send(zlib.gzipSync(JSON.stringify(payload)))).status, 200);
  const res = await fetch(`${BASE}/data/notices.json`);
  const text = await res.text();
  assert.equal(/비밀낱말|eywords|matched|searchChecked|error/.test(text), false);
  assert.deepEqual(JSON.parse(text).notices.map((n) => n.id), ['1', '2']);
  const again = await fetch(`${BASE}/data/notices.json`, { headers: { 'If-None-Match': res.headers.get('etag') } });
  assert.equal(again.status, 304);
});

test('화면 파일만 내주고 보안 머리글을 붙인다', async () => {
  const page = await fetch(`${BASE}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(page.headers.get('content-security-policy'), /manifest-src 'self'/);
  for (const p of ['/favicon.ico', '/manifest.webmanifest', '/icons/favicon-32.png', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png']) {
    assert.equal((await fetch(BASE + p)).status, 200, p);
  }
  for (const p of ['/server.mjs', '/data/', '/scripts/crawl.mjs', '/lib/pretendard/..%2f..%2fserver.mjs']) {
    assert.equal((await fetch(BASE + p)).status, 404, p);
  }
  const status = await new Promise((resolve) => http.get({ port: PORT, path: '/%' }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 400);
});
