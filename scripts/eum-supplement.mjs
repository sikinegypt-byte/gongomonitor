import crypto from 'node:crypto';
import { fetchPage, encodeEucKrPercent } from './http.mjs';
import { parseNoticeTableHtml, matchKeywords } from './parsers.mjs';
import { MUNICIPALITIES } from './municipalities.mjs';
import { hideSearchWords } from './private.mjs';

const EUM_LIST_URL = 'https://www.eum.go.kr/web/gs/gv/gvGosiList.jsp';

const REGION_ALIASES = {
  서울특별시: '서울',
  부산광역시: '부산',
  대구광역시: '대구',
  인천광역시: '인천',
  광주광역시: '광주',
  대전광역시: '대전',
  울산광역시: '울산',
  세종특별자치시: '세종',
  경기도: '경기',
  강원특별자치도: '강원',
  강원도: '강원',
  충청북도: '충북',
  충청남도: '충남',
  전북특별자치도: '전북',
  전라북도: '전북',
  전라남도: '전남',
  경상북도: '경북',
  경상남도: '경남',
  제주특별자치도: '제주',
};

const MERGED_CITY = '전남광주통합특별시';

const REGION_FULL_NAME = {
  서울: '서울특별시',
  부산: '부산광역시',
  대구: '대구광역시',
  인천: '인천광역시',
  광주: '광주광역시',
  대전: '대전광역시',
  울산: '울산광역시',
  세종: '세종특별자치시',
  경기: '경기도',
  강원: '강원특별자치도',
  충북: '충청북도',
  충남: '충청남도',
  전북: '전북특별자치도',
  전남: '전라남도',
  경북: '경상북도',
  경남: '경상남도',
  제주: '제주특별자치도',
};

function cleanMuniShortName(name = '') {
  return name
    .replace(/\([^)]*\)/g, '')
    .replace(/^(서울|부산|대구|인천|광주|대전|울산|경기|강원|경남)\s+/, '')
    .trim();
}

/** 기관 이름의 낱말이 지자체 이름과 똑같을 때만 그 지자체로 본다('달서구'는 '서구'가 아님). 여러 곳이면 고르지 않는다. */
export function matchMunicipalityFromText(orgText = '', noticeNo = '', title = '') {
  const combined = `${orgText} ${noticeNo} ${title}`;
  const merged = combined.includes(MERGED_CITY);
  const full = Object.keys(REGION_ALIASES).find((name) => combined.includes(name));
  const regions = merged ? ['전남', '광주'] : full ? [REGION_ALIASES[full]] : [];
  const words = new Set(`${orgText} ${noticeNo}`.split(/[\s()]+/));
  const names = (m) => [cleanMuniShortName(m.name), m.name.match(/\(([^)]+)\)/)?.[1]];
  const found = MUNICIPALITIES.filter(
    (m) => m.tier === 'basic' && (regions.length === 0 || regions.includes(m.region)) && names(m).some((name) => words.has(name))
  );
  if (found.length > 0) return found.length === 1 ? found[0] : null;
  const org = orgText.trim().split(/\s+/)[0];
  const local = orgText.trim().split(/\s+/).slice(1).some((w) => /(시|군|구)$/.test(w));
  const name = org === '전라남도' || org === '광주광역시' ? MERGED_CITY : org;
  return (!local && MUNICIPALITIES.find((m) => m.tier === 'metro' && m.name === name)) || null;
}

/** 시·도 이름으로 찾으면 그 안의 시군구 공고까지 나오므로 본청 것만 고른다. */
function isFrom(muni, r) {
  if (muni.tier !== 'metro') return true;
  return matchMunicipalityFromText(r.org || r.department, r.noticeNo, r.title)?.id === muni.id;
}

export function makeEumNotice(muni, r, matched, keywords) {
  const { date } = r;
  const keyBase = r.noticeNo
    ? `eum:${muni.id}:${r.noticeNo}`
    : `eum:${muni.id}:${date}:${r.title}`;
  const id = `${muni.id}-${crypto.createHash('sha1').update(keyBase).digest('hex').slice(0, 12)}`;
  return {
    id,
    region: muni.region,
    municipalityId: muni.id,
    municipality: muni.name,
    tier: muni.tier,
    noticeNo: r.noticeNo || '',
    title: r.title,
    department: r.department || '',
    date,
    url: hideSearchWords(r.url || EUM_LIST_URL, keywords),
    matchedKeywords: matched,
    firstSeenAt: new Date().toISOString(),
    sourceTag: 'eum',
  };
}

function buildEucKrQuery(params) {
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeEucKrPercent(String(v))}`);
  }
  return parts.join('&');
}

async function fetchEumQuery(params, cookies) {
  const query = buildEucKrQuery({ pageNo: 1, listSize: 30, ...params });
  const res = await fetchPage(`${EUM_LIST_URL}?${query}`, { cookies, timeoutMs: 12000 });
  if (!res.ok) throw new Error(`HTTP ${res.statusCode}`);
  return parseNoticeTableHtml(res.html, { mode: 'generic', baseUrl: res.url });
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, next));
}

export async function fetchEumNationwideSupplement(keywords, failedMunicipalities = []) {
  const collected = new Map();
  const cookies = new Map();

  try {
    await fetchPage(EUM_LIST_URL, { cookies, timeoutMs: 12000 });
  } catch (err) {
    console.log(`[eum-supplement] Unavailable (${err.message})`);
    return [];
  }

  let failed = 0;
  const sweepTasks = [];
  for (const kw of keywords) {
    for (let pageNo = 1; pageNo <= 5; pageNo++) {
      sweepTasks.push({ kw, pageNo });
    }
  }

  let nationwideCount = 0;
  await runPool(sweepTasks, 6, async ({ kw, pageNo }) => {
    try {
      const rows = await fetchEumQuery({ zonenm: kw, pageNo, listSize: 30 }, cookies);
      for (const r of rows) {
        const matched = matchKeywords(`${r.title} ${r.noticeNo}`, keywords);
        if (matched.length === 0) continue;
        const muni = matchMunicipalityFromText(r.org || r.department, r.noticeNo, r.title);
        if (!muni) continue;
        const item = makeEumNotice(muni, r, matched, keywords);
        if (!item.date) continue;
        if (!collected.has(item.id)) nationwideCount++;
        collected.set(item.id, item);
      }
    } catch {
      failed++;
    }
  });

  let rescuedMunis = 0;
  if (failedMunicipalities.length > 0) {
    await runPool(failedMunicipalities, 6, async (muni) => {
      const shortName = cleanMuniShortName(muni.name);
      const regionFull = REGION_FULL_NAME[muni.region] || '';
      const orgQueries = [];
      if (/구$/.test(shortName) && regionFull) {
        orgQueries.push(`${regionFull} ${shortName}`);
      } else {
        orgQueries.push(shortName);
      }
      if (muni.region === '광주') orgQueries.push(`${MERGED_CITY} ${shortName}`);
      const parenMatch = muni.name.match(/\(([^)]+)\)/);
      if (parenMatch && regionFull) {
        orgQueries.push(`${regionFull} ${parenMatch[1].trim()}`);
      }

      let activeField = 'chrgorg';
      let activeOrgQuery = orgQueries[0];
      let foundForMuni = false;

      for (const field of ['chrgorg', 'gosino']) {
        if (foundForMuni) break;
        for (const candidateOrg of orgQueries) {
          try {
            const latestRows = (
              await fetchEumQuery({ [field]: candidateOrg, pageNo: 1, listSize: 20 }, cookies)
            ).filter((r) => isFrom(muni, r));
            if (latestRows.length > 0) {
              activeField = field;
              activeOrgQuery = candidateOrg;
              foundForMuni = true;
              for (const r of latestRows) {
                const matched = matchKeywords(`${r.title} ${r.noticeNo}`, keywords);
                const item = makeEumNotice(muni, r, matched, keywords);
                if (!item.date) continue;
                collected.set(item.id, item);
              }
              break;
            }
          } catch {
            failed++;
          }
        }
      }

      if (foundForMuni) rescuedMunis++;

      for (const kw of keywords) {
        try {
          const kwRows = await fetchEumQuery(
            { [activeField]: activeOrgQuery, zonenm: kw, pageNo: 1, listSize: 20 },
            cookies
          );
          for (const r of kwRows) {
            const matched = matchKeywords(`${r.title} ${r.noticeNo}`, keywords);
            if (matched.length === 0 || !isFrom(muni, r)) continue;
            const item = makeEumNotice(muni, r, matched, keywords);
            if (!item.date) continue;
            collected.set(item.id, item);
          }
        } catch {
          failed++;
        }
      }
    });
  }

  const out = [...collected.values()];
  console.log(
    `[eum-supplement] Collected ${out.length} gazettes from eum.go.kr (nationwide=${nationwideCount}, rescuedMunis=${rescuedMunis}/${failedMunicipalities.length}, failedQueries=${failed})`
  );
  return out;
}
