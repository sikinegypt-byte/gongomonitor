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

async function requestCrawl(url, secret, ids, keywords, deadline) {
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
        signal: AbortSignal.timeout(Math.max(1000, Math.min(290_000, deadline - Date.now()))),
      });
      if (res.ok) return await res.json();
      const text = await res.text().catch(() => '');
      if ([429, 502, 503, 504].includes(res.status) && tries < 2 && Date.now() + 5000 < deadline) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
    } catch (err) {
      if (tries >= 2 || err.name === 'TimeoutError' || Date.now() + 5000 >= deadline) throw err;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

// 워크플로가 620초에 끊으므로 그 전에 스스로 마친다.
const TOTAL_LIMIT_MS = 590_000;

/** 늘 같은 곳이 뒤로 밀리지 않도록 시각마다 시작하는 자리를 옮긴다. */
export function rotate(ids, turn, size = 40) {
  const at = ids.length ? (turn * size) % ids.length : 0;
  return [...ids.slice(at), ...ids.slice(0, at)];
}

/**
 * 한 번에 맡기면 시간 안에 답이 오지 않으므로 나눠서, 두 묶음씩 함께 맡긴다.
 * 묶음이 끝날 때마다 그때까지 읽은 것을 save 로 남긴다. 시간이 모자라거나 실패하면 그때까지 읽은 것만 돌려준다.
 */
export async function crawlInTurns(ids, request, { size = 40, lanes = 2, limitMs = 330_000, save } = {}) {
  const startedAt = Date.now();
  const all = { updatedAt: '', sources: [], notices: [] };
  let next = 0;
  let failure = null;
  let saving = Promise.resolve();
  const lane = async () => {
    while (next < ids.length && (next === 0 || Date.now() - startedAt <= limitMs)) {
      const turn = ids.slice(next, next + size);
      next += size;
      try {
        const part = await request(turn);
        if (!Array.isArray(part?.sources) || !Array.isArray(part?.notices)) {
          throw new Error('국내 수집 응답 형식이 올바르지 않음');
        }
        all.updatedAt = part.updatedAt || all.updatedAt;
        all.sources.push(...part.sources);
        all.notices.push(...part.notices);
      } catch (err) {
        failure = err;
        console.log(`[gongomonitor-kr] ${turn.length}곳을 읽지 못함: ${err.message}`);
        return;
      }
      if (save) await (saving = saving.then(() => save(all)));
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  if (all.sources.length === 0 && failure) throw failure;
  if (next < ids.length) console.log(`[gongomonitor-kr] ${ids.length - next}곳은 맡기지 못함`);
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
  const unread = (args.retryFrom
    ? await listUnread(path.resolve(ROOT_DIR, args.retryFrom))
    : args.only
  ).filter((id) => known.has(id));
  const ids = rotate(unread, Math.floor(Date.now() / 3_600_000));

  if (ids.length === 0) {
    console.log('[gongomonitor-kr] 국내 재수집 대상 없음');
    return;
  }

  const startedAt = Date.now();
  console.log(`[gongomonitor-kr] 국내 수집 요청: ${ids.length}곳`);
  const deadline = startedAt + TOTAL_LIMIT_MS;
  const outFile = path.resolve(ROOT_DIR, args.out);
  const payload = await crawlInTurns(ids, (part) => requestCrawl(url, secret, part, DEFAULT_KEYWORDS, deadline), {
    save: (got) => writeShard(outFile, { ...got, updatedAt: got.updatedAt || new Date().toISOString() }),
  });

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
