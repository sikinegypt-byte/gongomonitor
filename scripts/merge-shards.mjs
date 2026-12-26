import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MUNICIPALITIES, DEFAULT_KEYWORDS, REGIONS } from './municipalities.mjs';
import { pruneAndSortNotices } from './crawl.mjs';
import { fetchEumNationwideSupplement } from './eum-supplement.mjs';
import { hideSearchWords, readShard } from './private.mjs';
import { decideSource, dedupeNotices, isDirect, statusRank } from './status.mjs';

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

async function main() {
  const inputs = process.argv.slice(2);
  const shardFiles = await collectShardFiles(inputs.length > 0 ? inputs : ['shards']);
  if (shardFiles.length === 0) {
    throw new Error('No shard JSON files found to merge.');
  }

  let existing = null;
  try {
    existing = JSON.parse(await fs.readFile(DATA_FILE, 'utf-8'));
  } catch {
    const cloudRunUrl = String(process.env.GOSI_CLOUD_RUN_URL || '').replace(/\/+$/, '');
    const ingestSecret = String(process.env.GOSI_INGEST_SECRET || '').trim();
    if (cloudRunUrl && ingestSecret) {
      try {
        const res = await fetch(`${cloudRunUrl}/api/snapshot`, {
          headers: { Authorization: `Bearer ${ingestSecret}` },
        });
        if (res.ok) {
          existing = await res.json();
        }
      } catch {
        existing = null;
      }
    }
  }

  const METRO_SAP_HOST = {
    'ic-metro': { host: 'announce.incheon.go.kr', sido: 'ic' },
    'gn-metro': { host: 'minwon.gyeongnam.go.kr', sido: 'gn' },
    'jj-metro': { host: 'sido.jeju.go.kr', sido: '' },
  };
  const SAEOL_Y_HOST = /(?:gangseo\.seoul\.kr|gangseo\.eminwon\.seoul\.kr|mokpo\.go\.kr)/i;

  const MOJIBAKE_RE = /\uFFFD|[\uF900-\uFAFF]/;
  const HTML_GARBAGE_RE = /class\s*=\s*["']|"\s*>|<\s*[a-z/]/i;
  const HEADER_TITLE_WORDS = new Set([
    '제목', '건명', '공고명', '고시공고번호', '고시번호', '공고번호', '고시공고구분',
    '번호', '연번', 'NO', '담당부서', '부서', '부서명', '작성자', '작성부서',
    '등록일', '등록일자', '게재일', '게재일자', '게재기간', '공고기간', '작성일',
    '고시일', '공고일', '조회', '조회수', '첨부', '첨부파일', '파일', '구분', '분류',
    '기관', '기관명', '자치구', '상태',
  ]);
  const isHeaderTitle = (s = '') => {
    const toks = String(s).trim().split(/[\s/|·,-]+/).filter(Boolean);
    return toks.length > 0 && toks.every((w) => HEADER_TITLE_WORDS.has(w));
  };
  const muniById = new Map(MUNICIPALITIES.map((m) => [m.id, m]));
  const mergedNotices = new Map();
  for (const n of existing?.notices || []) {
    if (n.sourceTag === 'eum' && /제\s*19\d{2}\s*[-–]/.test(n.noticeNo || '')) continue;
    if (/^[\d,]+$/.test(n.title)) continue;
    if (/^\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}$/.test(String(n.title || '').trim())) continue;
    if (n.noticeNo && n.title && n.title.trim() === n.noticeNo.trim()) continue;
    if (isHeaderTitle(n.title)) continue;
    if (HTML_GARBAGE_RE.test(n.title || '')) continue;
    if (MOJIBAKE_RE.test(n.title || '') || MOJIBAKE_RE.test(n.noticeNo || '')) continue;
    if (n.department && n.title && n.title.trim() === n.department.trim() && n.title.trim().length <= 12) continue;
    let fixedUrl = typeof n.url === 'string' ? n.url.replace(/;jsessionid=[^?&#]+/i, '') : n.url;
    if (typeof fixedUrl !== 'string' || !/^https?:\/\//i.test(fixedUrl)) {
      const m = muniById.get(n.municipalityId);
      fixedUrl = m?.homepage || '';
      if (!fixedUrl) continue;
    }
    if (typeof fixedUrl === 'string') {
      fixedUrl = hideSearchWords(fixedUrl, DEFAULT_KEYWORDS);
      if (fixedUrl.includes('OfrAction.do') && fixedUrl.includes('method=selectOfrNotAncmt')) {
        const want = SAEOL_Y_HOST.test(fixedUrl) ? 'Y' : 'N';
        fixedUrl = fixedUrl.replace(/([?&])subCheck=[YN]\b/, `$1subCheck=${want}`);
      } else if (METRO_SAP_HOST[n.municipalityId] && fixedUrl.includes('minwon.chungnam.go.kr')) {
        const { host, sido } = METRO_SAP_HOST[n.municipalityId];
        fixedUrl = fixedUrl
          .replace('minwon.chungnam.go.kr', host)
          .replace(/([?&])sido=[^&]*/, `$1sido=${sido}`);
      }
    }
    const fixedDept =
      n.department && n.title && (n.department.trim() === n.title.trim() || n.department.length > 35)
        ? ''
        : n.department;
    mergedNotices.set(
      n.id,
      fixedUrl === n.url && fixedDept === n.department ? n : { ...n, url: fixedUrl, department: fixedDept }
    );
  }

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const prevSourceById = new Map();
  const sourceById = new Map();
  for (const s of existing?.sources || []) prevSourceById.set(s.id, s);

  let totalElapsedMs = 0;
  for (const file of shardFiles) {
    const raw = await readShard(file);
    totalElapsedMs = Math.max(totalElapsedMs, Number(raw.elapsedMs) || 0);
    for (const s of raw.sources || []) {

      if (statusRank(sourceById.get(s.id)) > statusRank(s)) continue;
      sourceById.set(s.id, isDirect(s) ? { ...s, lastOkAt: nowIso } : s);
    }
    for (const notice of raw.notices || []) {
      const prev = mergedNotices.get(notice.id);
      mergedNotices.set(
        notice.id,
        prev ? { ...notice, firstSeenAt: prev.firstSeenAt || notice.firstSeenAt } : notice
      );
    }
  }

  const keywords = DEFAULT_KEYWORDS;

  const failedMunicipalities = MUNICIPALITIES.filter((m) => {
    const s = sourceById.get(m.id);
    return !s || !isDirect(s);
  });

  const eumNotices = await fetchEumNationwideSupplement(keywords, failedMunicipalities);
  for (const notice of eumNotices) {
    const prev = mergedNotices.get(notice.id);
    mergedNotices.set(
      notice.id,
      prev ? { ...notice, firstSeenAt: prev.firstSeenAt || notice.firstSeenAt } : notice
    );
  }

  const finalNotices = dedupeNotices(pruneAndSortNotices(mergedNotices, keywords));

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
  );

  const okCount = sources.filter((s) => s.status === 'ok').length;
  const matchedTotal = finalNotices.filter((n) => n.matchedKeywords.length > 0).length;
  const todayKst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  const todayMatched = finalNotices.filter(
    (n) => n.matchedKeywords.length > 0 && n.date === todayKst
  ).length;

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
    updatedAt: new Date().toISOString(),
    updatedAtKst: new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date()),
    keywords,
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
      todayMatched,
      elapsedMs: totalElapsedMs,
      regionSummary,
    },
    sources,
    notices: finalNotices,
  };

  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(payload), 'utf-8');

  const sizeKb = (Buffer.byteLength(JSON.stringify(payload), 'utf-8') / 1024).toFixed(1);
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
