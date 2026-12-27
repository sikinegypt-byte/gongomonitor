import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_KEYWORDS, MUNICIPALITIES } from './municipalities.mjs';
import { listUnread } from './crawl.mjs';
import { maskWords, writeShard } from './private.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { only: [], retryFrom: '', out: 'shards/shard-kr.json' };
  for (const a of argv) {
    if (a.startsWith('--only=')) {
      args.only = a.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a.startsWith('--retry-from=')) {
      args.retryFrom = a.slice('--retry-from='.length).trim();
    } else if (a.startsWith('--out=')) {
      args.out = a.slice('--out='.length).trim();
    }
  }
  return args;
}

async function requestCrawl(url, secret, ids, keywords) {
  const endpoint = `${url.replace(/\/+$/, '')}/api/crawl`;
  for (let tries = 1; ; tries++) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json; charset=utf-8',
          'Accept-Encoding': 'gzip',
        },
        body: JSON.stringify({ ids, keywords }),
        signal: AbortSignal.timeout(290_000),
      });
      if (res.ok) return await res.json();
      const text = await res.text().catch(() => '');
      if ((res.status === 502 || res.status === 503 || res.status === 504) && tries < 2) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
    } catch (err) {
      if (tries >= 2 || err.name === 'TimeoutError') throw err;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

/** 한 번에 맡기면 시간 안에 답이 오지 않으므로 나눠 맡긴다. 시간이 모자라거나 실패하면 그때까지 읽은 것만 돌려준다. */
export async function crawlInTurns(ids, request, { size = 40, limitMs = 300_000 } = {}) {
  const startedAt = Date.now();
  const all = { updatedAt: '', sources: [], notices: [] };
  for (let i = 0; i < ids.length; i += size) {
    if (i > 0 && Date.now() - startedAt > limitMs) {
      console.log(`[gongomonitor-kr] 시간이 모자라 ${ids.length - i}곳은 읽지 못함`);
      break;
    }
    try {
      const part = await request(ids.slice(i, i + size));
      if (!Array.isArray(part?.sources) || !Array.isArray(part?.notices)) {
        throw new Error('국내 수집 응답 형식이 올바르지 않음');
      }
      all.updatedAt = part.updatedAt || all.updatedAt;
      all.sources.push(...part.sources);
      all.notices.push(...part.notices);
    } catch (err) {
      if (all.sources.length === 0) throw err;
      console.log(`[gongomonitor-kr] ${err.message} — 앞서 읽은 것만 씀`);
      break;
    }
  }
  return all;
}

async function main() {
  const url = String(process.env.GOSI_KR_COLLECTOR_URL || '').trim();
  const secret = String(process.env.GOSI_INGEST_SECRET || '').trim();
  if (!url || !secret) {
    console.log('[gongomonitor-kr] 국내 수집 서버 주소가 설정되지 않아 건너뜀');
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  const known = new Set(MUNICIPALITIES.map((m) => m.id));
  const ids = (args.retryFrom
    ? await listUnread(path.resolve(ROOT_DIR, args.retryFrom))
    : args.only
  ).filter((id) => known.has(id));

  if (ids.length === 0) {
    console.log('[gongomonitor-kr] 국내 재수집 대상 없음');
    return;
  }

  const startedAt = Date.now();
  console.log(`[gongomonitor-kr] 국내 수집 요청: ${ids.length}곳`);
  const payload = await crawlInTurns(ids, (part) => requestCrawl(url, secret, part, DEFAULT_KEYWORDS));

  for (const st of payload.sources) {
    const icon = { ok: 'OK ', partial: 'PRT' }[st.status] || 'ERR';
    console.log(
      `  [${icon}] [${st.region}] ${st.name.padEnd(10)} | total=${String(st.count).padStart(
        3
      )} | match=${String(st.matchedCount).padStart(2)} | ${st.durationMs}ms ${
        st.error ? `| ${maskWords(st.error, DEFAULT_KEYWORDS).slice(0, 200)}` : ''
      }`
    );
  }

  const outFile = path.resolve(ROOT_DIR, args.out);
  await writeShard(outFile, {
    updatedAt: payload.updatedAt || new Date().toISOString(),
    sources: payload.sources,
    notices: payload.notices,
  });
  const okCount = payload.sources.filter((s) => s.status === 'ok').length;
  const prtCount = payload.sources.filter((s) => s.status === 'partial').length;
  console.log(
    `[gongomonitor-kr] 완료 (${Date.now() - startedAt}ms): OK ${okCount}, partial ${prtCount} / ${ids.length}곳, 공고 ${payload.notices.length}건 -> ${outFile}`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[gongomonitor-kr] Error:', err.message);
    process.exit(1);
  });
}
