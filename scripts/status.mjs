import { foldText, isRealTitle } from './parsers.mjs';
import { isOtherBoard } from './municipalities.mjs';
import { isCut } from './titles.mjs';

const CACHE_GRACE_MS = 5 * 3600 * 1000;

export const kstDate = (at = new Date()) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(at);

/** 앞서 모은 공고가 있으면 처음 본 때를 이어받는다. 게시판에 날짜가 없는 공고는 처음 본 날을 그대로 둔다. */
export function addNotice(map, notice) {
  const prev = map.get(notice.id);
  map.set(
    notice.id,
    prev
      ? {
          ...notice,
          title: isCut(notice.title) && !isCut(prev.title) ? prev.title : notice.title,
          date: notice.dateUnknown ? prev.date : notice.date,
          firstSeenAt: prev.firstSeenAt || notice.firstSeenAt,
        }
      : notice
  );
}

/** 날짜가 상세 화면에만 있는 게시판. 날짜를 모른 채 모아 둔 것은 빼고 등록일을 다시 읽는다. */
const DATED_IN_DETAIL = /^https?:\/\/www\.(?:geumsan|gimje)\.go\.kr\//;

/** 앞서 모은 공고 가운데 이어 갈 것. */
export const isKept = (n) =>
  isRealTitle(n.title, n.noticeNo) && !isOtherBoard(n.url) && !(n.dateUnknown && DATED_IN_DETAIL.test(n.url));

export const isDirect = (s) => s?.status === 'ok' || s?.status === 'partial';

export const statusRank = (s) => (s?.status === 'ok' ? (s.fallback ? 2 : 3) : s?.status === 'partial' ? 1 : 0);

export function decideSource({ muni, current, prev, eumCount, matchedCount, nowMs }) {
  const base = {
    id: muni.id,
    region: muni.region,
    shard: muni.shard,
    name: muni.name,
    tier: muni.tier,
    homepage: muni.homepage,
    matchedCount,
  };
  if (isDirect(current)) return { ...current, ...base };

  const failed = { count: 0, durationMs: 0, error: '이번 수집에서 빠짐', ...current };
  const prevAt = Date.parse(prev?.lastOkAt || '');
  const eumOnly = (prev?.endpoint || '').includes('eum.go.kr');
  if (prev?.searchChecked && isDirect(prev) && nowMs - prevAt <= CACHE_GRACE_MS) {
    return {
      ...prev,
      ...base,
      error: `이번 회차에는 못 읽음, 5시간 안에 확인함 | ${failed.error}`,
    };
  }
  return {
    ...failed,
    ...base,
    status: eumCount > 0 ? 'eum' : 'error',
    count: eumCount,
    endpoint: muni.homepage,
    lastOkAt: eumOnly ? undefined : prev?.lastOkAt,
  };
}

const bareTitle = (t) => foldText(t).replace(/(\.{2,}|…)$/, '').replace(/[·・•‧「」『』《》〈〉<>"'‘’“”]/g, '');

/** '○○군 공고 제2026-12호'의 '제2026-12호'. 기관 이름을 줄여 적은 번호와 견준다. */
const numberOf = (no) => no.match(/제20\d{2}-\d+호/)?.[0] || no;

/** 두 게시판에 함께 실린 같은 공고인지. 한쪽이 앞에 붙는 기관 이름을 줄여 적은 것만 같다고 본다. */
function sameNumber(a, b) {
  const [x, y] = [a, b].map((no) => no.replace(/^(고시공고번호|고시번호|공고번호)?[:：]?\d*(?=[가-힣])/, ''));
  return numberOf(x) !== x && numberOf(x) === numberOf(y) && (x.endsWith(y) || y.endsWith(x));
}

/** 공고 글이 아니라 첨부파일을 내려받는 주소. */
const isFile = (url = '') => /download/i.test(url);

export function dedupeNotices(notices) {
  const kept = [];
  const byDay = new Map();
  for (const n of notices) {
    const key = `${n.municipalityId}|${n.date}`;
    const day = byDay.get(key) || [];
    byDay.set(key, day);
    const t = bareTitle(n.title);
    const no = foldText(n.noticeNo);
    const at = day.findIndex(({ n: o, t: ot, no: ono }) => {
      if (no && ono && no !== ono) {
        const same = n.url === o.url ? numberOf(no) === numberOf(ono) : t === ot && sameNumber(no, ono);
        if (!same) return false;
      }
      if (!no && !ono && n.url !== o.url && t === ot) return false;
      if (n.sourceTag !== o.sourceTag) return false;
      return t.length >= 8 && ot.length >= 8 && (t.startsWith(ot) || ot.startsWith(t));
    });
    if (at < 0) {
      day.push({ n, t, no, i: kept.length });
      kept.push(n);
      continue;
    }
    const old = day[at];
    const first = (old.n.firstSeenAt || '') <= (n.firstSeenAt || '') ? old.n : n;
    const full = t.length > old.t.length ? n : old.n;
    const merged = {
      ...full,
      url: isFile(full.url) ? (full === n ? old.n : n).url : full.url,
      id: first.id,
      firstSeenAt: first.firstSeenAt,
      noticeNo: old.n.noticeNo || n.noticeNo,
      department: full.department || old.n.department || n.department,
      matchedKeywords: [...new Set([...old.n.matchedKeywords, ...n.matchedKeywords])],
    };
    const via = [...new Set([...(old.n.viaKeywords || []), ...(n.viaKeywords || [])])];
    if (via.length > 0) merged.viaKeywords = via;
    kept[old.i] = merged;
    day[at] = { n: merged, t: bareTitle(merged.title), no: foldText(merged.noticeNo), i: old.i };
  }
  return kept;
}
