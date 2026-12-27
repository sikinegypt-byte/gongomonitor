import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { fetchPage, isMuniHost } from '../scripts/http.mjs';

test('인증서를 확인할 수 없는 곳은 적어 둔 지자체일 때만 읽는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gongo-tls-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map((n) => path.join(dir, n));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  let hits = 0;
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    hits++;
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => res.end(`<p>공고 ${body}</p>`));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://localhost:${server.address().port}/`;
  try {
    await assert.rejects(fetchPage(url), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    assert.equal(hits, 0);
    const res = await fetchPage(url, { method: 'POST', body: 'a=1', allowOldTls: () => true });
    assert.match(res.html, /공고 a=1/);
    assert.equal(hits, 1);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('암호 방식만 오래된 곳은 인증서를 확인하며 읽는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gongo-old-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map((n) => path.join(dir, n));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const server = https.createServer(
    { key: fs.readFileSync(key), cert: fs.readFileSync(cert), minVersion: 'TLSv1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT:@SECLEVEL=0' },
    (req, res) => res.end('<p>공고</p>')
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://127.0.0.1:${server.address().port}/`;
  const said = [];
  const warn = console.warn;
  console.warn = (line) => said.push(line);
  try {
    await assert.rejects(fetchPage(url));
    assert.deepEqual(said, []);
    assert.match((await fetchPage(url, { allowOldTls: () => true })).html, /공고/);
    assert.match(said[0], /^\[오래된 암호 방식\] 127\.0\.0\.1/);
    assert.match(said[1], /^\[인증서 예외\] 127\.0\.0\.1 \(DEPTH_ZERO_SELF_SIGNED_CERT\)/);
  } finally {
    console.warn = warn;
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('인증서 예외는 수집 대상 지자체 누리집에만 둔다', () => {
  assert.ok(isMuniHost('www.jongno.go.kr'));
  assert.ok(isMuniHost('eminwon.jongno.go.kr'));
  for (const host of ['www.eum.go.kr', 'api.github.com', 'example.com', 'go.kr', 'jongno.go.kr.example.com']) assert.ok(!isMuniHost(host), host);
});
