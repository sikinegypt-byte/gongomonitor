(() => {
  const DEFAULT_REGIONS = [
    '서울',
    '부산',
    '대구',
    '인천',
    '광주',
    '대전',
    '울산',
    '세종',
    '경기',
    '강원',
    '충북',
    '충남',
    '전북',
    '전남',
    '경북',
    '경남',
    '제주',
  ];
  const STORAGE_BOOKMARKS = 'gosi_monitor_bookmarks_v1';
  const PAGE_SIZE = 60;

  const KINDS = [
    { id: 'power', name: '송전선로', re: /송전선로|송전|변전소|철탑|전원개발|\d+\s*[kK][vV]|㎸/i, icon: '<path d="M13 2L4.5 13.5H12L11 22L19.5 10.5H12L13 2z"/>' },
    { id: 'comp', name: '보상', re: /보상|분묘|토지수용|\d수용\d|확보사업/, icon: '<path d="M4 19V9l8-5 8 5v10z"/><path d="M9 19v-6h6v6"/>' },
    { id: 'water', name: '물길', re: /하천|하수|수면|상수도/, icon: '<path d="M3 9c3-3 6 3 9 0s6-3 9 0M3 15c3-3 6 3 9 0s6-3 9 0"/>' },
    { id: 'plan', name: '도시계획', re: /도시|지구단위|개발행위|산업단지|용도지역|토지구획/, icon: '<path d="M4 20V8h6v12M10 20V4h10v16M3 20h18M14 8.5h2M14 12.5h2"/>' },
    { id: 'road', name: '도로', re: /도로(?!명)|주차장/, icon: '<path d="M8 4L4 20M16 4l4 16M12 5v3M12 11v3M12 17v3"/>' },
    { id: 'hire', name: '채용', re: /채용|모집|선발|임용|합격자|기간제|공무직|시험/, icon: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.8 3.1-6 7-6s7 2.2 7 6"/>' },
    { id: 'etc', name: '그 밖', re: /(?:)/, icon: '<path d="M6 4h12v16H6zM9 9h6M9 13h6"/>' },
  ];
  const ICON_MARK = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7 4h10v16l-5-4-5 4z"/></svg>';
  const ICON_OPEN = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';

  const state = {
    data: null,
    notices: [],
    place: 'ALL', // 'ALL' · 'MARKS' · 'R:시도' · 지자체 id
    openRegion: '',
    kind: 'all',
    search: '',
    bookmarks: loadStoredBookmarks(),
    visibleCount: PAGE_SIZE,
  };

  const els = {};
  for (const id of [
    'searchInput', 'placeSelect', 'placeList', 'updatedAtText', 'placeName', 'placeCount', 'boardLink',
    'placeNote', 'kindChips', 'exportCsvBtn', 'noticeList', 'emptyState', 'emptyTitle', 'emptyBtn', 'loadMoreBtn',
  ]) {
    els[id] = document.getElementById(id);
  }

  function loadStoredBookmarks() {
    try {
      const raw = localStorage.getItem(STORAGE_BOOKMARKS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch {

    }
    return new Set();
  }

  function saveStoredBookmarks() {
    try {
      localStorage.setItem(STORAGE_BOOKMARKS, JSON.stringify([...state.bookmarks]));
    } catch {

    }
  }

  function escapeHtml(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegExp(str = '') {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function foldText(text) {
    return String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  }

  function parseSearchGroups(raw = '') {
    return String(raw)
      .split(/[,，]+/)
      .map((grp) =>
        grp
          .trim()
          .split(/\s+/)
          .filter(Boolean)
      )
      .filter((toks) => toks.length > 0);
  }

  function highlightText(text, terms) {
    const cleanTerms = terms.filter((t) => t && t.trim().length > 0);
    if (cleanTerms.length === 0) return escapeHtml(text);
    const pattern = cleanTerms.map(escapeRegExp).join('|');
    const re = new RegExp(`(${pattern})`, 'gi');
    return String(text || '')
      .split(re)
      .map((part, idx) => (idx % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)))
      .join('');
  }

  function getTodayKst() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  }

  const METRO_SAP_HOST = {
    'ic-metro': { host: 'announce.incheon.go.kr', sido: 'ic' },
    'gn-metro': { host: 'minwon.gyeongnam.go.kr', sido: 'gn' },
    'jj-metro': { host: 'sido.jeju.go.kr', sido: '' },
  };
  const SAEOL_Y_HOST = /(?:gangseo\.seoul\.kr|gangseo\.eminwon\.seoul\.kr|mokpo\.go\.kr)/i;

  function normalizeNoticeUrl(rawUrl, muniId = '') {
    let url = String(rawUrl || '').replace(/;jsessionid=[^?&#]+/i, '');
    if (!/^https?:\/\//i.test(url)) {
      const src = (state.data?.sources || []).find((s) => s.id === muniId);
      return src?.endpoint || src?.homepage || '#';
    }
    if (url.includes('OfrAction.do')) {
      if (url.includes('method=selectOfrNotAncmt')) {
        const want = SAEOL_Y_HOST.test(url) ? 'Y' : 'N';
        url = url.replace(/([?&])subCheck=[YN]\b/, `$1subCheck=${want}`);
      } else if (/\/OfrAction\.do$/i.test(url)) {
        url = url.replace(
          /\/emwp\/gov\/mogaha\/ntis\/web\/ofr\/action\/OfrAction\.do$/i,
          '/emwp/jsp/ofr/OfrNotAncmtLSub.jsp?not_ancmt_se_code=01,04&epcCheck=Y'
        );
      }
    } else if (METRO_SAP_HOST[muniId] && url.includes('minwon.chungnam.go.kr')) {
      const { host, sido } = METRO_SAP_HOST[muniId];
      url = url
        .replace('minwon.chungnam.go.kr', host)
        .replace(/([?&])sido=[^&]*/, `$1sido=${sido}`);
    }
    return url;
  }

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
    return toks.length > 0 && toks.every((w) => HEADER_WORDS_CHECK(w));
  };
  function HEADER_WORDS_CHECK(w) {
    return HEADER_TITLE_WORDS.has(w);
  }

  function isReadable(n) {
    const t = String(n.title || '').trim();
    if (!t || isHeaderTitle(t)) return false;
    if (/^\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}$/.test(t)) return false;
    if (HTML_GARBAGE_RE.test(t)) return false;
    if (MOJIBAKE_RE.test(t) || MOJIBAKE_RE.test(n.noticeNo || '')) return false;
    if (n.department && t === String(n.department).trim() && t.length <= 12) return false;
    return true;
  }

  function prepareNotices(list) {
    return (Array.isArray(list) ? list : [])
      .filter(isReadable)
      .map((n) => {
        const dept = String(n.department || '').trim();
        const department = dept === String(n.title).trim() || dept.length > 35 ? '' : dept;
        return {
          ...n,
          department,
          url: normalizeNoticeUrl(n.url, n.municipalityId),
          kind: KINDS.find((k) => k.re.test(n.title)).id,
          hay: foldText(`${n.region} ${n.municipality} ${n.noticeNo} ${n.title} ${department}`),
        };
      })
      .sort(
        (a, b) =>
          (b.date || '').localeCompare(a.date || '') || (b.firstSeenAt || '').localeCompare(a.firstSeenAt || '')
      );
  }

  const getSources = () => state.data?.sources || [];
  const getSource = (id) => getSources().find((s) => s.id === id);

  function getRegions() {
    const listed = Array.isArray(state.data?.regions) && state.data.regions.length > 0 ? state.data.regions : DEFAULT_REGIONS;
    return listed.filter((r) => getSources().some((s) => s.region === r));
  }

  // '충남 천안시' → '천안시'
  function shortName(source) {
    const name = String(source.name || '');
    return name.startsWith(`${source.region} `) ? name.slice(source.region.length + 1) : name;
  }

  // 공고번호 앞에 되풀이되는 지자체 이름을 뗀다: '천안시 서북구 공고 제2026-1호' → '서북구 공고 제2026-1호'
  function shortNo(n) {
    const words = String(n.noticeNo || '').trim().split(/\s+/);
    const own = String(n.municipality || '').split(' ').pop();
    const at = words.indexOf(own);
    return (at >= 0 && at < words.length - 1 ? words.slice(at + 1) : words).join(' ');
  }

  function placeLabel() {
    if (state.place === 'ALL') return '전국';
    if (state.place === 'MARKS') return '북마크';
    if (state.place.startsWith('R:')) return state.place.slice(2);
    const s = getSource(state.place);
    if (!s) return '전국';
    // 북구·고성군처럼 여러 시·도에 있는 이름은 시·도까지 적는다.
    const twin = getSources().some((o) => o.id !== s.id && shortName(o) === shortName(s));
    return twin ? s.name : shortName(s);
  }

  function isInPlace(n) {
    if (state.place === 'ALL') return true;
    if (state.place === 'MARKS') return state.bookmarks.has(n.id);
    if (state.place.startsWith('R:')) return n.region === state.place.slice(2);
    return n.municipalityId === state.place;
  }

  function getPlaceNotices() {
    const groups = parseSearchGroups(state.search).map((g) => g.map(foldText));
    return state.notices.filter(
      (n) => isInPlace(n) && (groups.length === 0 || groups.some((g) => g.every((w) => n.hay.includes(w))))
    );
  }

  function getVisibleNotices() {
    const list = getPlaceNotices();
    return state.kind === 'all' ? list : list.filter((n) => n.kind === state.kind);
  }

  const num = (n) => n.toLocaleString('ko-KR');

  function renderPlaces() {
    const byRegion = new Map();
    const byMuni = new Map();
    for (const n of state.notices) {
      byRegion.set(n.region, (byRegion.get(n.region) || 0) + 1);
      byMuni.set(n.municipalityId, (byMuni.get(n.municipalityId) || 0) + 1);
    }
    const words = parseSearchGroups(state.search).flat().map(foldText);
    const button = (id, name, count, { cls = '', attr = '', icon = '', check = false } = {}) => {
      const on = state.place === id;
      return `<button type="button" class="place ${cls} ${on ? 'is-on' : ''}" data-place="${escapeHtml(id)}" ${
        on ? 'aria-current="true"' : ''
      } ${attr}><span class="place-name">${icon}${escapeHtml(name)}</span><span class="count ${
        check ? 'is-check' : ''
      }">${check ? '직접 확인' : num(count)}</span></button>`;
    };
    const muniButton = (s, name) =>
      button(s.id, name, byMuni.get(s.id) || 0, { cls: 'place-in', check: s.status === 'error' });

    const found = words.length
      ? getSources().filter((s) => words.some((w) => foldText(s.name).includes(w)))
      : [];

    const top = els.placeList.scrollTop;
    els.placeList.innerHTML =
      button('ALL', '전국', state.notices.length) +
      button('MARKS', '북마크', state.notices.filter((n) => state.bookmarks.has(n.id)).length) +
      (found.length
        ? found.map((s) => muniButton(s, s.name)).join('')
        : getRegions()
            .map((r) => {
              const open = state.openRegion === r;
              const inside = open
                ? getSources()
                    .filter((s) => s.region === r)
                    .map((s) => muniButton(s, shortName(s)))
                    .join('')
                : '';
              return (
                button(`R:${r}`, r, byRegion.get(r) || 0, { attr: `aria-expanded="${open}"`, icon: ICON_OPEN }) + inside
              );
            })
            .join(''));
    els.placeList.scrollTop = top;
  }

  function renderPlaceSelect() {
    els.placeSelect.innerHTML =
      '<option value="ALL">전국</option><option value="MARKS">북마크</option>' +
      getRegions()
        .map(
          (r) =>
            `<optgroup label="${escapeHtml(r)}"><option value="R:${escapeHtml(r)}">${escapeHtml(r)} 전체</option>${getSources()
              .filter((s) => s.region === r)
              .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(shortName(s))}</option>`)
              .join('')}</optgroup>`
        )
        .join('');
    els.placeSelect.value = state.place;
  }

  function renderHead(inPlace) {
    els.placeName.textContent = placeLabel();
    els.placeCount.textContent = `공고 ${num(inPlace.length)}건`;

    const source = getSource(state.place);
    const board = source ? source.endpoint || source.homepage : '';
    els.boardLink.hidden = !/^https?:\/\//i.test(board || '');
    if (!els.boardLink.hidden) els.boardLink.href = board;

    let note = '';
    if (source?.status === 'error') {
      note = '이번에는 이 지자체 게시판을 읽지 못했습니다. 새 공고가 빠져 있을 수 있으니 원문 게시판에서 직접 확인하세요.';
    } else if (source?.status === 'eum') {
      note = '이 지자체 게시판은 읽지 못해 토지이음에 오른 공고로 채웠습니다. 빠진 것이 있을 수 있으니 원문 게시판도 확인하세요.';
    }
    els.placeNote.textContent = note;
    els.placeNote.hidden = !note;
  }

  function renderKinds(inPlace) {
    const count = new Map();
    for (const n of inPlace) count.set(n.kind, (count.get(n.kind) || 0) + 1);
    const chip = (id, name, c) =>
      `<button type="button" class="chip kind-${id} ${state.kind === id ? 'is-on' : ''}" data-kind="${id}" aria-pressed="${
        state.kind === id
      }">${name} ${num(c)}</button>`;
    els.kindChips.innerHTML =
      chip('all', '전체', inPlace.length) +
      KINDS.filter((k) => count.get(k.id) || k.id === state.kind)
        .map((k) => chip(k.id, k.name, count.get(k.id) || 0))
        .join('');
  }

  function renderNotice(n, terms, showPlace) {
    const kind = KINDS.find((k) => k.id === n.kind);
    const saved = state.bookmarks.has(n.id);
    const sub = [showPlace ? n.municipality : '', n.department, shortNo(n)].filter(Boolean);
    return `
      <li class="notice">
        <span class="tile kind-${kind.id}" title="${kind.name}"><svg aria-hidden="true" viewBox="0 0 24 24">${kind.icon}</svg></span>
        <div class="notice-text">
          <a class="notice-title" href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer">${highlightText(n.title, terms)}</a>
          <p class="notice-sub">${sub.map((t) => `<span>${escapeHtml(t)}</span>`).join('')}</p>
        </div>
        <button type="button" class="mark ${saved ? 'is-saved' : ''}" data-bookmark-id="${escapeHtml(n.id)}" aria-pressed="${saved}" aria-label="북마크" title="${
          saved ? '북마크 빼기' : '북마크에 담기'
        }">${ICON_MARK}</button>
      </li>`;
  }

  function renderMain() {
    const inPlace = getPlaceNotices();
    renderHead(inPlace);
    renderKinds(inPlace);

    const list = state.kind === 'all' ? inPlace : inPlace.filter((n) => n.kind === state.kind);
    const terms = parseSearchGroups(state.search).flat();
    const showPlace = !getSource(state.place);
    els.noticeList.innerHTML = list
      .slice(0, state.visibleCount)
      .map((n) => renderNotice(n, terms, showPlace))
      .join('');

    const rest = list.length - state.visibleCount;
    els.loadMoreBtn.hidden = rest <= 0;
    els.loadMoreBtn.textContent = `더 보기 (${num(Math.max(rest, 0))}건 남음)`;

    els.emptyState.hidden = list.length > 0;
    if (list.length === 0) {
      const wide = state.search && state.place !== 'ALL';
      els.emptyBtn.hidden = false;
      if (wide) {
        els.emptyTitle.textContent = `${placeLabel()}에서 찾은 공고가 없습니다.`;
        els.emptyBtn.textContent = '전국에서 찾기';
        els.emptyBtn.dataset.act = 'wide';
      } else if (state.search || state.kind !== 'all') {
        els.emptyTitle.textContent = '찾은 공고가 없습니다.';
        els.emptyBtn.textContent = '모두 보기';
        els.emptyBtn.dataset.act = 'clear';
      } else {
        els.emptyTitle.textContent =
          state.place === 'MARKS'
            ? '담아 둔 공고가 없습니다. 공고 오른쪽의 책갈피를 누르면 여기에 모입니다.'
            : '모아 둔 공고가 없습니다.';
        els.emptyBtn.hidden = true;
      }
    }
  }

  function renderAll() {
    renderPlaces();
    renderMain();
  }

  function goPlace(id) {
    state.place = id;
    state.kind = 'all';
    state.visibleCount = PAGE_SIZE;
    const source = getSource(id);
    if (source) state.openRegion = source.region;
    els.placeSelect.value = id;
    renderAll();
    if (window.scrollY > 0 && window.innerWidth > 860) window.scrollTo(0, 0);
  }

  function exportCsv() {
    const rows = getVisibleNotices();
    if (rows.length === 0) {
      alert('받을 공고가 없습니다.');
      return;
    }
    const headers = ['시·도', '지자체', '고시공고번호', '제목', '담당부서', '등록일', '원문URL'];
    const csvEscape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      headers.map(csvEscape).join(','),
      ...rows.map((n) =>
        [
          n.region,
          n.municipality,
          n.noticeNo,
          n.title,
          n.department,
          n.date,
          n.url,
        ]
          .map(csvEscape)
          .join(',')
      ),
    ];

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `고시공고_${placeLabel().replace(/\s+/g, '')}_${getTodayKst()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function bindEvents() {
    els.placeList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-place]');
      if (!btn) return;
      const id = btn.dataset.place;
      if (id.startsWith('R:')) {
        const region = id.slice(2);
        // 이미 고른 시·도를 다시 누르면 접는다.
        state.openRegion = state.openRegion === region && state.place === id ? '' : region;
      }
      goPlace(id);
      [...els.placeList.querySelectorAll('[data-place]')].find((b) => b.dataset.place === id)?.focus({ preventScroll: true });
      if (id === `R:${state.openRegion}`) {
        const row = els.placeList.querySelector('[aria-expanded="true"]');
        els.placeList.scrollTop += row.getBoundingClientRect().top - els.placeList.getBoundingClientRect().top - 2;
      }
    });

    els.placeSelect.addEventListener('change', (e) => goPlace(e.target.value));

    let searchTimer = null;
    els.searchInput.addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.search = e.target.value;
        state.kind = 'all';
        state.visibleCount = PAGE_SIZE;
        renderAll();
      }, 150);
    });

    els.kindChips.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-kind]');
      if (!btn) return;
      state.kind = btn.dataset.kind;
      state.visibleCount = PAGE_SIZE;
      renderMain();
      els.kindChips.querySelector(`[data-kind="${state.kind}"]`)?.focus({ preventScroll: true });
    });

    els.noticeList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-bookmark-id]');
      if (!btn) return;
      const id = btn.dataset.bookmarkId;
      if (state.bookmarks.has(id)) state.bookmarks.delete(id);
      else state.bookmarks.add(id);
      saveStoredBookmarks();
      renderPlaces();
      if (state.place === 'MARKS') {
        renderMain();
        return;
      }
      const saved = state.bookmarks.has(id);
      btn.classList.toggle('is-saved', saved);
      btn.setAttribute('aria-pressed', String(saved));
      btn.title = saved ? '북마크 빼기' : '북마크에 담기';
    });

    els.emptyBtn.addEventListener('click', () => {
      if (els.emptyBtn.dataset.act === 'clear') {
        state.search = '';
        els.searchInput.value = '';
      }
      goPlace(els.emptyBtn.dataset.act === 'wide' ? 'ALL' : state.place);
    });

    els.loadMoreBtn.addEventListener('click', () => {
      state.visibleCount += PAGE_SIZE;
      renderMain();
    });

    els.exportCsvBtn.addEventListener('click', exportCsv);
  }

  async function init() {
    try {
      const res = await fetch(`./data/notices.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      state.notices = prepareNotices(state.data.notices);
      els.updatedAtText.textContent = state.data.updatedAtKst ? `최근 수집 ${state.data.updatedAtKst}` : '아직 수집 기록이 없습니다';
      renderPlaceSelect();
      bindEvents();
      renderAll();
    } catch (err) {
      els.updatedAtText.textContent = '공고를 불러오지 못했습니다';
      els.emptyState.hidden = false;
      els.emptyTitle.textContent = `공고를 불러오지 못했습니다. 잠시 뒤 새로고침하세요. (${err.message})`;
      els.emptyBtn.hidden = true;
    }
  }

  init();
})();
