import crypto from 'node:crypto';
import { fetchPage, encodeEucKrPercent } from './http.mjs';
import { parseNoticeTableHtml, matchKeywords } from './parsers.mjs';
import { MUNICIPALITIES } from './municipalities.mjs';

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

function matchMunicipalityFromText(orgText = '', noticeNo = '', title = '') {
  const combined = `${orgText} ${noticeNo} ${title}`;
  let detectedRegion = '';
  for (const [full, short] of Object.entries(REGION_ALIASES)) {
    if (combined.includes(full)) {
      detectedRegion = short;
      break;
    }
  }

  const candidates = MUNICIPALITIES.filter((m) => m.tier === 'basic');
  for (const m of candidates) {
    const shortName = cleanMuniShortName(m.name);
    if (detectedRegion && m.region !== detectedRegion) continue;
    if (
      orgText.includes(m.name) ||
      orgText.includes(shortName) ||
      noticeNo.includes(shortName)
    ) {
      return m;
    }
  }
  return null;
}

function deriveEumDate(r) {
  if (r.date) return r.date;
  const ym = String(r.noticeNo || '').match(/제?\s*(20\d{2})\s*[-–년]?/);
  if (ym) return `${ym[1]}-01-01`;
  const tm = String(r.title || '').match(/\b(202\d)\b/);
  if (tm) return `${tm[1]}-01-01`;
  return '';
}

function makeEumNotice(muni, r, matched) {
  const date = deriveEumDate(r);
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
    department: r.department || '국토부 토지이음 연계',
    date,
    url: r.url || EUM_LIST_URL,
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

function buildUtf8Query(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  return sp.toString();
}

let detectedEumTransport = null;

async function executeEumRequest(params, cookies, transport) {
  const fullParams = {
    pageNo: String(params.pageNo || 1),
    listSize: String(params.listSize || 30),
    zonenm: params.zonenm || '',
    chrgorg: params.chrgorg || '',
    gosino: params.gosino || '',
  };

  let res;
  if (transport === 'euckr-post') {
    res = await fetchPage(EUM_LIST_URL, {
      method: 'POST',
      body: buildEucKrQuery(fullParams),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: EUM_LIST_URL,
      },
      cookies,
      timeoutMs: 12000,
    });
  } else if (transport === 'utf8-post') {
    res = await fetchPage(EUM_LIST_URL, {
      method: 'POST',
      body: buildUtf8Query(fullParams),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Referer: EUM_LIST_URL,
      },
      cookies,
      timeoutMs: 12000,
    });
  } else if (transport === 'utf8-get') {
    res = await fetchPage(`${EUM_LIST_URL}?${buildUtf8Query(fullParams)}`, {
      cookies,
      timeoutMs: 12000,
    });
  } else {
    res = await fetchPage(`${EUM_LIST_URL}?${buildEucKrQuery(fullParams)}`, {
      cookies,
      timeoutMs: 12000,
    });
  }

  if (!res.ok) return [];
  return parseNoticeTableHtml(res.html, { mode: 'generic', baseUrl: res.url });
}

async function detectEumKoreanTransport(cookies) {
  const candidates = ['euckr-get', 'euckr-post', 'utf8-post', 'utf8-get'];
  for (const mode of candidates) {
    try {
      const rows = await executeEumRequest(
        { zonenm: '도시계획', pageNo: 1, listSize: 10 },
        cookies,
        mode
      );
      if (rows.length > 0) {
        console.log(`[eum-supplement] Detected Korean transport: ${mode} (${rows.length} probe rows)`);
        return mode;
      }
    } catch {

    }
  }
  console.log('[eum-supplement] Korean transport probe returned 0 rows; defaulting to euckr-get');
  return 'euckr-get';
}

async function fetchEumQuery(params, cookies) {
  const transport = detectedEumTransport || 'euckr-get';
  return executeEumRequest(params, cookies, transport);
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

  detectedEumTransport = await detectEumKoreanTransport(cookies);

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
        const item = makeEumNotice(muni, r, matched);
        if (!item.date) continue;
        if (!collected.has(item.id)) nationwideCount++;
        collected.set(item.id, item);
      }
    } catch {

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
            const latestRows = await fetchEumQuery(
              { [field]: candidateOrg, pageNo: 1, listSize: 20 },
              cookies
            );
            if (latestRows.length > 0) {
              activeField = field;
              activeOrgQuery = candidateOrg;
              foundForMuni = true;
              for (const r of latestRows) {
                const matched = matchKeywords(`${r.title} ${r.noticeNo}`, keywords);
                const item = makeEumNotice(muni, r, matched);
                if (!item.date) continue;
                collected.set(item.id, item);
              }
              break;
            }
          } catch {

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
            if (matched.length === 0) continue;
            const item = makeEumNotice(muni, r, matched);
            if (!item.date) continue;
            collected.set(item.id, item);
          }
        } catch {

        }
      }
    });
  }

  const out = [...collected.values()];
  console.log(
    `[eum-supplement] Collected ${out.length} gazettes from eum.go.kr (nationwide=${nationwideCount}, rescuedMunis=${rescuedMunis}/${failedMunicipalities.length}, transport=${detectedEumTransport})`
  );
  return out;
}
