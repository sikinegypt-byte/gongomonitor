import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MUNICIPALITIES, DEFAULT_KEYWORDS, REGIONS, isOtherBoard } from './municipalities.mjs';
import { pruneAndSortNotices } from './crawl.mjs';
import { fetchEumNationwideSupplement } from './eum-supplement.mjs';
import { cleanTitle } from './parsers.mjs';
import { hideSearchWords, readShard } from './private.mjs';
import { addNotice, isKept, decideSource, dedupeNotices, isDirect, statusRank } from './status.mjs';
import { fillTitles, isCut } from './titles.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_FILE = path.join(ROOT_DIR, 'data', 'notices.json');

async function collectShardFiles(inputs) {
  const files = [];
  for (const raw of inputs) {
    const full = path.resolve(ROOT_DIR, raw);
    try {
      const stat = await fs.stat(full);
      if (stat.isDirectory()) {
        const entries = await fs.readdir(full, { withFileTypes: true });
        for (const e of entries) {
          const child = path.join(full, e.name);
          if (e.isDirectory()) {
            const sub = await fs.readdir(child);
            for (const f of sub) {
              if (f.endsWith('.json')) files.push(path.join(child, f));
            }
          } else if (e.name.endsWith('.json')) {
            files.push(child);
          }
        }
      } else if (full.endsWith('.json')) {
        files.push(full);
      }
    } catch {
    }
  }
  return files;
}

/** 앞서 모은 공고. 서버가 있는데 받지 못하면 멈춘다 — 그대로 이어 가면 모아 둔 공고를 지운 채 덮어쓰게 된다. */
async function loadExisting() {
  try {
    return JSON.parse(await fs.readFile(DATA_FILE, 'utf-8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const url = String(process.env.GOSI_CLOUD_RUN_URL || '').replace(/\/+$/, '');
  const secret = String(process.env.GOSI_INGEST_SECRET || '').trim();
  if (!url || !secret) return null;
  for (let tries = 1; ; tries++) {
    try {
      const res = await fetch(`${url}/api/snapshot`, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(60000),
      });
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (tries === 4) throw new Error(`앞서 모은 공고를 서버에서 받지 못함 (${err.message})`);
      await new Promise((r) => setTimeout(r, tries * 5000));
    }
  }
}

async function main() {
  const inputs = process.argv.slice(2);
  const shardFiles = await collectShardFiles(inputs.length > 0 ? inputs : ['shards']);
  if (shardFiles.length === 0) {
    throw new Error('No shard JSON files found to merge.');
  }

  const keywords = DEFAULT_KEYWORDS;
  const existing = await loadExisting();
  const mergedNotices = new Map();
  for (const n of existing?.notices || []) {
    if (isKept(n)) mergedNotices.set(n.id, { ...n, title: cleanTitle(n.title) });
  }

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const prevSourceById = new Map();
  const sourceById = new Map();
  for (const s of existing?.sources || []) prevSourceById.set(s.id, s);

  let readCount = 0;
  for (const file of shardFiles) {
    let raw;
    try {
      raw = await readShard(file);
      readCount++;
    } catch (err) {
      console.log(`::warning::${path.basename(file)} 을 열지 못해 건너뜀 (${err.message})`);
      continue;
    }
    for (const s of raw.sources || []) {
      if (statusRank(sourceById.get(s.id)) > statusRank(s)) continue;
      sourceById.set(s.id, isDirect(s) ? { ...s, lastOkAt: nowIso } : s);
    }
    for (const notice of raw.notices || []) if (!isOtherBoard(notice.url)) addNotice(mergedNotices, notice);
  }
  if (readCount === 0) throw new Error('열 수 있는 수집 파일이 없음');

  const failedMunicipalities = MUNICIPALITIES.filter((m) => {
    const s = sourceById.get(m.id);
    return !s || !isDirect(s);
  });

  const eumNotices = await fetchEumNationwideSupplement(keywords, failedMunicipalities);
  for (const notice of eumNotices) addNotice(mergedNotices, notice);

  // 내보내기 직전에 모든 주소에서 검색어를 한 번 더 지운다.
  const pruned = dedupeNotices(pruneAndSortNotices(mergedNotices, keywords));
  const cutCount = pruned.filter((n) => isCut(n.title)).length;
  const filledCount = await fillTitles(pruned);
  console.log(`[merge-shards] 잘린 제목 ${cutCount}건 가운데 ${filledCount}건을 채움`);
  const finalNotices = dedupeNotices(pruned).map((n) => ({
    ...n,
    url: hideSearchWords(n.url, keywords),
  }));

  const retainedMatchByMuni = new Map();
  const retainedEumByMuni = new Map();
  for (const n of finalNotices) {
    if (n.matchedKeywords.length > 0) {
      retainedMatchByMuni.set(
        n.municipalityId,
        (retainedMatchByMuni.get(n.municipalityId) || 0) + 1
      );
    }
    if (n.sourceTag === 'eum') {
      retainedEumByMuni.set(
        n.municipalityId,
        (retainedEumByMuni.get(n.municipalityId) || 0) + 1
      );
    }
  }

  const sources = MUNICIPALITIES.map((m) =>
    decideSource({
      muni: m,
      current: sourceById.get(m.id),
      prev: prevSourceById.get(m.id),
      eumCount: retainedEumByMuni.get(m.id) || 0,
      matchedCount: retainedMatchByMuni.get(m.id) || 0,
      nowMs,
    })
  ).map((s) => ({ ...s, endpoint: hideSearchWords(s.endpoint, keywords) }));

  const okCount = sources.filter((s) => s.status === 'ok').length;
  const matchedTotal = finalNotices.filter((n) => n.matchedKeywords.length > 0).length;

  const regionSummary = {};
  for (const reg of REGIONS) {
    const regSources = sources.filter((s) => s.region === reg);
    regionSummary[reg] = {
      total: regSources.length,
      ok: regSources.filter((s) => s.status === 'ok').length,
      matched: finalNotices.filter((n) => n.region === reg && n.matchedKeywords.length > 0).length,
    };
  }

  const payload = {
    updatedAt: nowIso,
    updatedAtKst: new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date()),
    regions: REGIONS,
    summary: {
      totalMunicipalities: sources.length,
      basicMunicipalities: sources.filter((s) => s.tier === 'basic').length,
      okMunicipalities: okCount,
      partialMunicipalities: sources.filter((s) => s.status === 'partial').length,
      eumMunicipalities: sources.filter((s) => s.status === 'eum').length,
      errorMunicipalities: sources.filter((s) => s.status === 'error').length,
      totalNotices: finalNotices.length,
      matchedNotices: matchedTotal,
      regionSummary,
    },
    sources,
    notices: finalNotices,
  };

  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(payload), 'utf-8');

  const sizeKb = ((await fs.stat(DATA_FILE)).size / 1024).toFixed(1);
  console.log(
    `[merge-shards] Merged ${shardFiles.length} shards -> ${okCount}/${sources.length} OK, ${finalNotices.length} notices (${matchedTotal} matched), ${sizeKb} KB`
  );
  for (const reg of REGIONS) {
    const rs = regionSummary[reg];
    console.log(`  - ${reg}: ${rs.ok}/${rs.total} OK | matched=${rs.matched}`);
  }
}

main().catch((err) => {
  console.error('[merge-shards] Fatal error:', err);
  process.exit(1);
});
