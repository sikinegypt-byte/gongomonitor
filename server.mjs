import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { saveSnapshotToFirestore, loadSnapshotFromFirestore } from './scripts/firestore-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOST = '0.0.0.0';
const MAX_INGEST_BYTES = 16 * 1024 * 1024;
const FIRESTORE_POLL_TTL_MS = 60 * 1000;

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
};

const ALLOWED_STATIC_FILES = new Set(['/index.html', '/styles.css', '/app.js']);
const FONT_FILE_RE = /^\/lib\/pretendard\/(?:pretendard-gov\.css|LICENSE\.txt|woff2-dynamic-subset\/[\w.-]+\.woff2)$/;

let liveSnapshot = {
  source: 'none',
  gzipBuffer: null,
  publicGzipBuffer: null,
  publicRawBuffer: null,
  meta: {
    updatedAt: '',
    updatedAtKst: '',
    okMunicipalities: 0,
    matchedNotices: 0,
  },
};
let lastFirestoreCheckMs = 0;
let inflightFirestoreRefresh = null;

function extractMeta(parsed) {
  return {
    updatedAt: String(parsed.updatedAt || ''),
    updatedAtKst: String(parsed.updatedAtKst || ''),
    okMunicipalities: Number(parsed.summary?.okMunicipalities || 0),
    matchedNotices: Number(parsed.summary?.matchedNotices || 0),
  };
}

function buildPublicBuffers(rawBuffer) {
  try {
    const parsed = JSON.parse(rawBuffer.toString('utf-8'));
    const summary = parsed.summary
      ? {
          totalMunicipalities: parsed.summary.totalMunicipalities,
          basicMunicipalities: parsed.summary.basicMunicipalities,
          okMunicipalities: parsed.summary.okMunicipalities,
          totalNotices: parsed.summary.totalNotices,
        }
      : undefined;
    const sources = Array.isArray(parsed.sources)
      ? parsed.sources.map(({ matchedCount, error, searchChecked, ...rest }) => rest)
      : [];
    const notices = Array.isArray(parsed.notices)
      ? parsed.notices.map(({ matchedKeywords, viaKeywords, ...rest }) => rest)
      : [];
    const sanitized = {
      updatedAt: parsed.updatedAt,
      updatedAtKst: parsed.updatedAtKst,
      regions: parsed.regions,
      summary,
      sources,
      notices,
    };
    const publicRawBuffer = Buffer.from(JSON.stringify(sanitized), 'utf-8');
    const publicGzipBuffer = zlib.gzipSync(publicRawBuffer, { level: 6 });
    return { publicRawBuffer, publicGzipBuffer };
  } catch {
    return { publicRawBuffer: rawBuffer, publicGzipBuffer: zlib.gzipSync(rawBuffer, { level: 6 }) };
  }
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
    const parsed = JSON.parse(rawBuffer.toString('utf-8'));
    const meta = extractMeta(parsed);
    if (!liveSnapshot.gzipBuffer || isNewerIso(meta.updatedAt, liveSnapshot.meta.updatedAt)) {
      const { publicRawBuffer, publicGzipBuffer } = buildPublicBuffers(rawBuffer);
      liveSnapshot = {
        source: 'bundled',
        gzipBuffer: zlib.gzipSync(rawBuffer, { level: 6 }),
        publicGzipBuffer,
        publicRawBuffer,
        meta,
      };
    }
  } catch {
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
      if (!result || result.unchanged) return;
      if (isNewerIso(result.meta.updatedAt, liveSnapshot.meta.updatedAt)) {
        const rawBuffer = zlib.gunzipSync(result.gzipBuffer);
        const { publicRawBuffer, publicGzipBuffer } = buildPublicBuffers(rawBuffer);
        liveSnapshot = {
          source: 'firestore',
          gzipBuffer: result.gzipBuffer,
          publicGzipBuffer,
          publicRawBuffer,
          meta: result.meta,
        };
      }
    } catch (err) {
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

    const rawBuffer = isGzipped ? zlib.gunzipSync(body) : body;
    const parsed = JSON.parse(rawBuffer.toString('utf-8'));
    if (!parsed || !Array.isArray(parsed.notices) || !parsed.summary) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid notices payload structure' }));
      return;
    }

    const gzipBuffer = isGzipped ? body : zlib.gzipSync(rawBuffer, { level: 6 });
    const meta = extractMeta(parsed);
    const { publicRawBuffer, publicGzipBuffer } = buildPublicBuffers(rawBuffer);

    let storedInFirestore = false;
    let firestoreError = '';
    try {
      await saveSnapshotToFirestore(gzipBuffer, meta);
      storedInFirestore = true;
    } catch (err) {
      firestoreError = err.message;
    }

    liveSnapshot = {
      source: storedInFirestore ? 'firestore' : 'memory',
      gzipBuffer,
      publicGzipBuffer,
      publicRawBuffer,
      meta,
    };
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
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: err.message }));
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
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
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
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'X-Data-Source': liveSnapshot.source,
    Vary: 'Accept-Encoding',
  };

  if (acceptEncoding.includes('gzip')) {
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(liveSnapshot.publicGzipBuffer);
    return;
  }

  const raw = liveSnapshot.publicRawBuffer || zlib.gunzipSync(liveSnapshot.publicGzipBuffer);
  res.writeHead(200, headers);
  res.end(raw);
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    let pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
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

    const filePath = path.join(__dirname, pathname.slice(1));
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Accept-Encoding',
    };

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (acceptEncoding.includes('gzip') && data.length > 1024 && ext !== '.woff2') {
      const gz = zlib.gzipSync(data, { level: 6 });
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(gz);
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

await loadLocalFallbackSnapshot();
refreshSnapshotFromFirestore(true).catch(() => {});

server.listen(PORT, HOST, () => {
  console.log(`[gongomonitor] Listening on http://${HOST}:${PORT}`);
});
