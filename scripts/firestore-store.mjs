import crypto from 'node:crypto';

const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

const CHUNK_SIZE_BYTES = 500 * 1024;

let cachedToken = null;
let cachedTokenExpMs = 0;

function getConfig() {
  return {
    projectId: process.env.GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '',
    databaseId: process.env.FIRESTORE_DB || 'gosi-monitor-db',
  };
}

function docUrl(docPath) {
  const { projectId, databaseId } = getConfig();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents/${docPath}`;
}

async function getAccessToken() {
  const now = Date.now();
  if (cachedToken && now < cachedTokenExpMs) {
    return cachedToken;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(METADATA_TOKEN_URL, {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    if (!json.access_token) return null;
    cachedToken = json.access_token;
    cachedTokenExpMs = now + Math.max(60, (Number(json.expires_in) || 300) - 60) * 1000;
    return cachedToken;
  } catch {
    return null;
  }
}

async function firestoreRequest(method, docPath, bodyObj = null) {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Metadata access token unavailable (not running on GCP)');
  }

  const headers = {
    Authorization: `Bearer ${token}`,
  };
  let body;
  if (bodyObj !== null) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(bodyObj);
  }

  const res = await fetch(docUrl(docPath), {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(15000),
  });

  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Firestore ${method} ${docPath} failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return res.json();
}

// 자리 둘을 번갈아 쓴다. 저장이 중간에 끊겨도 latest_meta 가 가리키는 앞의 것은 온전히 남는다.
const chunkPath = (slot, i) => `snapshots/latest_chunk_${slot}${i}`;

export async function saveSnapshotToFirestore(gzipBuffer, meta) {
  const before = await firestoreRequest('GET', 'snapshots/latest_meta');
  const slot = before?.fields?.slot?.stringValue === 'a' ? 'b' : 'a';
  const chunkCount = Math.max(1, Math.ceil(gzipBuffer.length / CHUNK_SIZE_BYTES));
  const sha256 = crypto.createHash('sha256').update(gzipBuffer).digest('hex');

  const chunkWrites = [];
  for (let i = 0; i < chunkCount; i++) {
    const slice = gzipBuffer.subarray(i * CHUNK_SIZE_BYTES, (i + 1) * CHUNK_SIZE_BYTES);
    const doc = {
      fields: {
        index: { integerValue: String(i) },
        updatedAt: { stringValue: String(meta.updatedAt || '') },
        data: { bytesValue: slice.toString('base64') },
      },
    };
    chunkWrites.push(firestoreRequest('PATCH', chunkPath(slot, i), doc));
  }
  await Promise.all(chunkWrites);

  const metaDoc = {
    fields: {
      updatedAt: { stringValue: String(meta.updatedAt || '') },
      updatedAtKst: { stringValue: String(meta.updatedAtKst || '') },
      slot: { stringValue: slot },
      chunkCount: { integerValue: String(chunkCount) },
      gzipBytes: { integerValue: String(gzipBuffer.length) },
      sha256: { stringValue: sha256 },
      okMunicipalities: { integerValue: String(meta.okMunicipalities || 0) },
      matchedNotices: { integerValue: String(meta.matchedNotices || 0) },
    },
  };
  await firestoreRequest('PATCH', 'snapshots/latest_meta', metaDoc);

  return { chunkCount, gzipBytes: gzipBuffer.length, sha256 };
}

export async function loadSnapshotFromFirestore(currentUpdatedAt = '') {
  const metaDoc = await firestoreRequest('GET', 'snapshots/latest_meta');
  if (!metaDoc || !metaDoc.fields) {
    return null;
  }

  const f = metaDoc.fields;
  const meta = {
    updatedAt: f.updatedAt?.stringValue || '',
    updatedAtKst: f.updatedAtKst?.stringValue || '',
    chunkCount: Number(f.chunkCount?.integerValue || 0),
    gzipBytes: Number(f.gzipBytes?.integerValue || 0),
    sha256: f.sha256?.stringValue || '',
    okMunicipalities: Number(f.okMunicipalities?.integerValue || 0),
    matchedNotices: Number(f.matchedNotices?.integerValue || 0),
  };

  if (meta.chunkCount <= 0) return null;
  if (currentUpdatedAt && meta.updatedAt === currentUpdatedAt) {
    return { unchanged: true, meta };
  }

  const chunkDocs = await Promise.all(
    Array.from({ length: meta.chunkCount }, (_, i) =>
      firestoreRequest('GET', chunkPath(f.slot?.stringValue || '', i))
    )
  );

  const buffers = [];
  for (let i = 0; i < chunkDocs.length; i++) {
    const b64 = chunkDocs[i]?.fields?.data?.bytesValue;
    if (!b64) {
      throw new Error(`Missing Firestore snapshot chunk ${i}`);
    }
    buffers.push(Buffer.from(b64, 'base64'));
  }

  const gzipBuffer = Buffer.concat(buffers);
  if (meta.sha256 && crypto.createHash('sha256').update(gzipBuffer).digest('hex') !== meta.sha256) {
    throw new Error('저장된 자료가 온전하지 않음');
  }

  return { unchanged: false, gzipBuffer, meta };
}
