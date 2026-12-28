import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isAudience } from './scripts/auth.mjs';
import { saveSnapshotToFirestore, loadSnapshotFromFirestore } from './scripts/firestore-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOST = '0.0.0.0';
const MAX_INGEST_BYTES = 16 * 1024 * 1024;
const MAX_CRAWL_REQ_BYTES = 256 * 1024;
const MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024;
const FIRESTORE_POLL_TTL_MS = 60 * 1000;
const ENABLE_KR_CRAWLER = process.env.ENABLE_KR_CRAWLER === '1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const ALLOWED_STATIC_FILES = new Set([
  '/index.html',
  '/styles.css',
  '/app.js',
  '/favicon.ico',
  '/manifest.webmanifest',
  '/icons/favicon-32.png',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
]);
const FONT_FILE_RE = /^\/lib\/pretendard\/(?:pretendard-gov\.css|LICENSE\.txt|woff2-dynamic-subset\/[\w.-]+\.woff2)$/;

let liveSnapshot = {
  source: 'none',
  gzipBuffer: null,
  publicGzipBuffer: null,
  meta: {
    updatedAt: '',
    updatedAtKst: '',
    okMunicipalities: 0,
    matchedNotices: 0,
  },
};
let lastFirestoreCheckMs = 0;
let inflightFirestoreRefresh = null;
let firestoreFailed = false;

function extractMeta(parsed) {
  return {
    updatedAt: String(parsed.updatedAt || ''),
    updatedAtKst: String(parsed.updatedAtKst || ''),
    okMunicipalities: Number(parsed.summary?.okMunicipalities || 0),
    matchedNotices: Number(parsed.summary?.matchedNotices || 0),
  };
}

const pick = (row, names) => Object.fromEntries(names.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
const PUBLIC_NOTICE = [
  'id', 'region', 'municipalityId', 'municipality', 'noticeNo', 'title', 'department', 'date', 'url', 'firstSeenAt', 'sourceTag',
];
const PUBLIC_SOURCE = ['id', 'region', 'name', 'homepage', 'status', 'endpoint', 'lastOkAt'];

/** 화면이 받는 자료. 여기 적은 칸만 담아 날짜 순서로 세운다. */
function buildPublicGzip(parsed) {
  const notices = parsed.notices
    .map((n) => pick(n, PUBLIC_NOTICE))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.id).localeCompare(String(b.id)));
  return zlib.gzipSync(
    JSON.stringify({
      updatedAt: parsed.updatedAt,
      updatedAtKst: parsed.updatedAtKst,
      regions: parsed.regions,
      sources: (parsed.sources || []).map((s) => pick(s, PUBLIC_SOURCE)),
      notices,
    }),
    { level: 6 }
  );
}

function parseSnapshot(gzipBuffer) {
  const parsed = JSON.parse(zlib.gunzipSync(gzipBuffer, { maxOutputLength: MAX_SNAPSHOT_BYTES }).toString('utf-8'));
  if (!Array.isArray(parsed?.notices) || !parsed.summary) throw new Error('Invalid notices payload structure');
  return parsed;
}

function makeSnapshot(source, gzipBuffer) {
  const parsed = parseSnapshot(gzipBuffer);
  return { source, gzipBuffer, publicGzipBuffer: buildPublicGzip(parsed), meta: extractMeta(parsed) };
}

function isNewerIso(candidateIso, currentIso) {
  if (!candidateIso) return false;
  if (!currentIso) return true;
  const a = Date.parse(candidateIso);
  const b = Date.parse(currentIso);
  if (Number.isNaN(a)) return false;
  if (Number.isNaN(b)) return true;
  return a >= b;
}

async function loadLocalFallbackSnapshot() {
  try {
    const filePath = path.join(__dirname, 'data', 'notices.json');
    const rawBuffer = await fs.readFile(filePath);
    const snapshot = makeSnapshot('bundled', zlib.gzipSync(rawBuffer, { level: 6 }));
    if (!liveSnapshot.gzipBuffer || isNewerIso(snapshot.meta.updatedAt, liveSnapshot.meta.updatedAt)) {
      liveSnapshot = snapshot;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[gongomonitor] data/notices.json 을 읽지 못함:', err.message);
  }
}

async function refreshSnapshotFromFirestore(force = false) {
  const now = Date.now();
  if (!force && liveSnapshot.publicGzipBuffer && now - lastFirestoreCheckMs < FIRESTORE_POLL_TTL_MS) {
    return;
  }
  if (inflightFirestoreRefresh) {
    return inflightFirestoreRefresh;
  }

  inflightFirestoreRefresh = (async () => {
    try {
      const result = await loadSnapshotFromFirestore(liveSnapshot.meta.updatedAt);
      lastFirestoreCheckMs = Date.now();
      firestoreFailed = false;
      if (!result || result.unchanged) return;
      if (isNewerIso(result.meta.updatedAt, liveSnapshot.meta.updatedAt)) {
        liveSnapshot = makeSnapshot('firestore', result.gzipBuffer);
      }
    } catch (err) {
      firestoreFailed = true;
      if (liveSnapshot.publicGzipBuffer) {
        lastFirestoreCheckMs = Date.now();
      }
      console.warn('[gongomonitor] Firestore refresh failed:', err.message);
    } finally {
      inflightFirestoreRefresh = null;
    }
  })();

  return inflightFirestoreRefresh;
}

function verifyBearerToken(authHeader = '') {
  const expected = process.env.INGEST_SECRET || '';
  if (!expected) return false;
  const m = String(authHeader).match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const a = Buffer.from(m[1].trim(), 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleIngest(req, res) {
  if (!verifyBearerToken(req.headers.authorization)) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
    return;
  }

  try {
    const body = await readRequestBody(req, MAX_INGEST_BYTES);
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const contentEncoding = String(req.headers['content-encoding'] || '').toLowerCase();
    const isGzipped =
      contentEncoding.includes('gzip') ||
      contentType.includes('application/gzip') ||
      (body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b);

    const gzipBuffer = isGzipped ? body : zlib.gzipSync(body, { level: 6 });
    const snapshot = makeSnapshot('memory', gzipBuffer);
    const { meta } = snapshot;

    let storedInFirestore = false;
    let firestoreError = '';
    try {
      await saveSnapshotToFirestore(gzipBuffer, meta);
      storedInFirestore = true;
    } catch (err) {
      console.warn('[gongomonitor] Firestore save failed:', err.message);
      firestoreError = '저장하지 못함';
    }

    liveSnapshot = { ...snapshot, source: storedInFirestore ? 'firestore' : 'memory' };
    lastFirestoreCheckMs = Date.now();

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        ...meta,
        gzipBytes: gzipBuffer.length,
        storedInFirestore,
        ...(firestoreError ? { firestoreError } : {}),
      })
    );
  } catch (err) {
    console.warn('[gongomonitor] request failed:', err.message);
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '요청을 처리하지 못했습니다' }));
  }
}

async function handlePrivateSnapshotGet(req, res) {
  if (!verifyBearerToken(req.headers.authorization)) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
    return;
  }

  await refreshSnapshotFromFirestore(true);
  if (!liveSnapshot.gzipBuffer) {
    await loadLocalFallbackSnapshot();
  }
  if (!liveSnapshot.gzipBuffer) {
    // 아직 없는 것(404)과 저장소를 못 읽은 것(503)을 가린다. 수집 쪽은 503이면 덮어쓰지 않고 멈춘다.
    res.writeHead(firestoreFailed ? 503 : 404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'No snapshot available' }));
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Vary: 'Accept-Encoding',
  };
  if (acceptEncoding.includes('gzip')) {
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(liveSnapshot.gzipBuffer);
    return;
  }
  res.writeHead(200, headers);
  res.end(zlib.gunzipSync(liveSnapshot.gzipBuffer));
}

async function handleNoticesGet(req, res) {
  await refreshSnapshotFromFirestore(!liveSnapshot.publicGzipBuffer);
  if (!liveSnapshot.publicGzipBuffer) {
    await loadLocalFallbackSnapshot();
  }
  if (!liveSnapshot.publicGzipBuffer) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Notices data unavailable' }));
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Data-Source': liveSnapshot.source,
    ETag: `W/"${liveSnapshot.meta.updatedAt}"`,
    Vary: 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === headers.ETag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  if (acceptEncoding.includes('gzip')) {
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(liveSnapshot.publicGzipBuffer);
    return;
  }

  res.writeHead(200, headers);
  res.end(zlib.gunzipSync(liveSnapshot.publicGzipBuffer));
}

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
};

const staticFiles = new Map();

/** 화면 파일은 처음 한 번만 읽고 압축해 두고 쓴다. */
async function loadStatic(pathname) {
  const kept = staticFiles.get(pathname);
  if (kept) return kept;
  const data = await fs.readFile(path.join(__dirname, pathname.slice(1)));
  const ext = path.extname(pathname).toLowerCase();
  const isBinary = ext === '.woff2' || ext === '.png' || ext === '.ico';
  const file = { ext, data, gzip: data.length > 1024 && !isBinary ? zlib.gzipSync(data, { level: 9 }) : null };
  staticFiles.set(pathname, file);
  return file;
}

function readPathname(req) {
  try {
    return decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
  } catch {
    return null;
  }
}

async function handleCrawl(req, res) {
  if (!verifyBearerToken(req.headers.authorization)) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
    return;
  }

  try {
    const body = await readRequestBody(req, MAX_CRAWL_REQ_BYTES);
    const parsed = JSON.parse(body.toString('utf-8') || '{}');
    const ids = Array.isArray(parsed.ids)
      ? parsed.ids.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 250)
      : [];
    const keywords = Array.isArray(parsed.keywords)
      ? parsed.keywords.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 50)
      : [];
    if (ids.length === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'ids array required' }));
      return;
    }

    const { crawlTargets } = await import('./scripts/crawl.mjs');
    const payload = await crawlTargets(ids, keywords, { concurrency: 8, runLimitMs: 240_000 });
    const raw = Buffer.from(JSON.stringify(payload), 'utf-8');
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Vary: 'Accept-Encoding',
    };
    if (acceptEncoding.includes('gzip')) {
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(zlib.gzipSync(raw, { level: 6 }));
      return;
    }
    res.writeHead(200, headers);
    res.end(raw);
  } catch (err) {
    console.warn('[gongomonitor] request failed:', err.message);
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '요청을 처리하지 못했습니다' }));
  }
}

async function verifySchedulerOidc(authHeader = '') {
  const expectedEmail = String(process.env.SCHEDULER_SA_EMAIL || '').trim();
  const expectedAud = String(process.env.SCHEDULER_AUDIENCE || '').trim();
  if (!expectedEmail || !expectedAud) return false;
  const m = String(authHeader).match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  try {
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(m[1].trim())}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return false;
    const info = await res.json();
    return (
      info.email === expectedEmail &&
      String(info.email_verified) === 'true' &&
      isAudience(info.aud, expectedAud)
    );
  } catch {
    return false;
  }
}

async function handleDispatch(req, res) {
  const ok = verifyBearerToken(req.headers.authorization) || (await verifySchedulerOidc(req.headers.authorization));
  if (!ok) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
    return;
  }

  const repo = String(process.env.GITHUB_REPO || '').trim();
  const token = String(process.env.GITHUB_DISPATCH_TOKEN || '').trim();
  if (!repo || !token) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'GitHub dispatch not configured' }));
    return;
  }

  try {
    const ghRes = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/crawl.yml/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'gongomonitor-scheduler',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(15000),
    });
    if (ghRes.status === 204 || ghRes.ok) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, dispatched: true }));
      return;
    }
    console.warn('[gongomonitor] dispatch failed:', ghRes.status, (await ghRes.text().catch(() => '')).slice(0, 200));
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, status: ghRes.status, error: '수집을 시작하지 못했습니다' }));
  } catch (err) {
    console.warn('[gongomonitor] request failed:', err.message);
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '수집을 시작하지 못했습니다' }));
  }
}

const server = http.createServer(async (req, res) => {
  try {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    let pathname = readPathname(req);
    if (pathname === null) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (ENABLE_KR_CRAWLER) {
      if (pathname === '/api/crawl' && req.method === 'POST') {
        await handleCrawl(req, res);
        return;
      }
      if (pathname === '/api/dispatch' && req.method === 'POST') {
        await handleDispatch(req, res);
        return;
      }
      if (pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ status: 'ok', mode: 'kr-collector' }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    if (pathname === '/api/ingest' && req.method === 'POST') {
      await handleIngest(req, res);
      return;
    }

    if (pathname === '/api/snapshot' && req.method === 'GET') {
      await handlePrivateSnapshotGet(req, res);
      return;
    }

    if (pathname === '/healthz') {
      await refreshSnapshotFromFirestore(false);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          status: 'ok',
          source: liveSnapshot.source,
          updatedAt: liveSnapshot.meta.updatedAt,
          updatedAtKst: liveSnapshot.meta.updatedAtKst,
          okMunicipalities: liveSnapshot.meta.okMunicipalities,
        })
      );
      return;
    }

    if (pathname === '/data/notices.json') {
      await handleNoticesGet(req, res);
      return;
    }

    if (pathname === '/' || pathname === '') {
      pathname = '/index.html';
    }

    const isFont = FONT_FILE_RE.test(pathname);
    if (!ALLOWED_STATIC_FILES.has(pathname) && !isFont) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const { ext, data, gzip } = await loadStatic(pathname);
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control':
        ext === '.woff2'
          ? 'public, max-age=31536000, immutable'
          : ext === '.png' || ext === '.ico' || ext === '.svg'
            ? 'public, max-age=86400'
            : 'no-cache, must-revalidate',
      Vary: 'Accept-Encoding',
    };

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (gzip && acceptEncoding.includes('gzip')) {
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(gzip);
      return;
    }

    res.writeHead(200, headers);
    res.end(data);
  } catch (err) {
    console.error('[gongomonitor] Request error:', err);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error');
  }
});

if (!ENABLE_KR_CRAWLER) {
  await loadLocalFallbackSnapshot();
  refreshSnapshotFromFirestore(true).catch(() => {});
}

server.listen(PORT, HOST, () => {
  console.log(`[gongomonitor] Listening on http://${HOST}:${PORT}${ENABLE_KR_CRAWLER ? ' (kr-collector)' : ''}`);
});
