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

  const state = {
    data: null,
    mode: 'all',
    region: 'ALL',
    municipalityId: 'ALL',
    periodDays: 'ALL',
    search: '',
    sort: 'date-desc',
    includeMetro: true,
    bookmarks: loadStoredBookmarks(),
    visibleCount: PAGE_SIZE,
    sourceStatusFilter: 'ALL',
    sourceRegionFilter: 'ALL',
    sourceSearch: '',
  };

  const els = {
    syncBadge: document.getElementById('syncBadge'),
    updatedAtText: document.getElementById('updatedAtText'),
    sourceHealthChip: document.getElementById('sourceHealthChip'),
    toggleSourcesBtn: document.getElementById('toggleSourcesBtn'),
    closeSourcesBtn: document.getElementById('closeSourcesBtn'),
    sourcesPanel: document.getElementById('sourcesPanel'),
    sourceStatusTabs: document.getElementById('sourceStatusTabs'),
    sourceRegionSelect: document.getElementById('sourceRegionSelect'),
    sourceSearchInput: document.getElementById('sourceSearchInput'),
    sourcesGrid: document.getElementById('sourcesGrid'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    statSources: document.getElementById('statSources'),
    statToday: document.getElementById('statToday'),
    statTodayDate: document.getElementById('statTodayDate'),
    statTotal: document.getElementById('statTotal'),
    statBookmarks: document.getElementById('statBookmarks'),
    tabAllCount: document.getElementById('tabAllCount'),
    tabBookmarksCount: document.getElementById('tabBookmarksCount'),
    includeMetroCheckbox: document.getElementById('includeMetroCheckbox'),
    regionPills: document.getElementById('regionPills'),
    municipalitySelect: document.getElementById('municipalitySelect'),
    periodSelect: document.getElementById('periodSelect'),
    searchInput: document.getElementById('searchInput'),
    sortSelect: document.getElementById('sortSelect'),
    resultsSummary: document.getElementById('resultsSummary'),
    noticeTableBody: document.getElementById('noticeTableBody'),
    noticeCardList: document.getElementById('noticeCardList'),
    emptyState: document.getElementById('emptyState'),
    emptyTitle: document.getElementById('emptyTitle'),
    emptyDesc: document.getElementById('emptyDesc'),
    clearFiltersBtn: document.getElementById('clearFiltersBtn'),
    loadMoreWrap: document.getElementById('loadMoreWrap'),
    loadMoreBtn: document.getElementById('loadMoreBtn'),
    footerMeta: document.getElementById('footerMeta'),
  };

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

  function getRegions() {
    if (Array.isArray(state.data?.regions) && state.data.regions.length > 0) {
      return state.data.regions;
    }
    return DEFAULT_REGIONS;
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

  function isNewNotice(notice) {
    if (!notice.firstSeenAt) return false;
    const diffMs = Date.now() - Date.parse(notice.firstSeenAt);
    return Number.isFinite(diffMs) && diffMs >= 0 && diffMs <= 48 * 3600 * 1000;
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

  function getScopedNotices() {
    if (!state.data?.notices) return [];
    return state.data.notices
      .filter((n) => {
        if (!state.includeMetro && n.tier === 'metro') return false;
        const t = String(n.title || '').trim();
        if (!t || isHeaderTitle(t)) return false;
        if (/^\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}$/.test(t)) return false;
        if (HTML_GARBAGE_RE.test(t)) return false;
        if (MOJIBAKE_RE.test(t) || MOJIBAKE_RE.test(n.noticeNo || '')) return false;
        if (n.department && t === String(n.department).trim() && t.length <= 12) return false;
        return true;
      })
      .map((n) => ({
        ...n,
        department:
          n.department && (String(n.department).trim() === String(n.title || '').trim() || String(n.department).length > 35)
            ? ''
            : n.department,
        url: normalizeNoticeUrl(n.url, n.municipalityId),
      }));
  }

  function getFilteredNotices() {
    const scoped = getScopedNotices();
    const nowMs = Date.now();
    const searchGroups = parseSearchGroups(state.search);

    const filtered = scoped.filter((n) => {
      if (state.mode === 'bookmarks' && !state.bookmarks.has(n.id)) return false;

      if (state.region !== 'ALL' && n.region !== state.region) return false;
      if (state.municipalityId !== 'ALL' && n.municipalityId !== state.municipalityId) return false;

      if (state.periodDays !== 'ALL') {
        const days = Number(state.periodDays);
        if (days === 1) {
          if (n.date !== getTodayKst()) return false;
        } else if (n.date) {
          const ts = Date.parse(n.date);
          if (Number.isFinite(ts) && nowMs - ts > days * 86400 * 1000) return false;
        }
      }

      if (searchGroups.length > 0) {
        const hay = foldText(`${n.region} ${n.municipality} ${n.noticeNo} ${n.title} ${n.department}`);
        const via = (n.viaKeywords || []).map(foldText);
        const hit = searchGroups.some((tokens) =>
          tokens.every((tok) => {
            const needle = foldText(tok);
            return hay.includes(needle) || via.some((v) => v.includes(needle));
          })
        );
        if (!hit) return false;
      }

      return true;
    });

    filtered.sort((a, b) => {
      if (state.sort === 'date-asc') {
        return (a.date || '').localeCompare(b.date || '');
      }
      if (state.sort === 'muni') {
        const r = (a.region || '').localeCompare(b.region || '', 'ko');
        if (r !== 0) return r;
        const m = (a.municipality || '').localeCompare(b.municipality || '', 'ko');
        if (m !== 0) return m;
        return (b.date || '').localeCompare(a.date || '');
      }
      const d = (b.date || '').localeCompare(a.date || '');
      if (d !== 0) return d;
      return (b.firstSeenAt || '').localeCompare(a.firstSeenAt || '');
    });

    return filtered;
  }

  function renderStatsAndTabs() {
    const scoped = getScopedNotices();
    const todayKst = getTodayKst();
    const todayTotal = scoped.filter((n) => n.date === todayKst).length;
    const savedInScope = scoped.filter((n) => state.bookmarks.has(n.id)).length;
    const sources = state.data?.sources || [];
    const activeCount = sources.filter((s) => s.status !== 'error').length;

    els.statTotal.textContent = scoped.length.toLocaleString('ko-KR');
    els.statToday.textContent = todayTotal.toLocaleString('ko-KR');
    els.statTodayDate.textContent = `${todayKst} (KST)`;
    els.statSources.textContent = sources.length > 0 ? `${activeCount}/${sources.length}` : '-';
    els.statBookmarks.textContent = state.bookmarks.size.toLocaleString('ko-KR');

    els.tabAllCount.textContent = scoped.length.toLocaleString('ko-KR');
    els.tabBookmarksCount.textContent = savedInScope.toLocaleString('ko-KR');

    els.sourceHealthChip.textContent = `${activeCount}/${sources.length}`;
    els.updatedAtText.textContent = state.data?.updatedAtKst
      ? `최근 수집 ${state.data.updatedAtKst}`
      : '아직 수집 기록 없음';

    if (activeCount === 0 && sources.length > 0) {
      els.syncBadge.classList.add('is-warn');
    } else {
      els.syncBadge.classList.remove('is-warn');
    }
  }

  function renderRegionPills() {
    const regions = getRegions();
    const scoped = getScopedNotices();
    const countByRegion = new Map();
    let totalCount = 0;

    for (const n of scoped) {
      const relevant = state.mode === 'bookmarks' ? state.bookmarks.has(n.id) : true;
      if (relevant) {
        totalCount++;
        countByRegion.set(n.region, (countByRegion.get(n.region) || 0) + 1);
      }
    }

    const pills = [
      `<button type="button" class="pill ${state.region === 'ALL' ? 'is-active' : ''}" data-region="ALL">전국 <span class="pill-count">${totalCount}</span></button>`,
      ...regions.map((reg) => {
        const cnt = countByRegion.get(reg) || 0;
        const active = state.region === reg ? 'is-active' : '';
        const dim = cnt === 0 ? 'is-zero' : '';
        return `<button type="button" class="pill ${active} ${dim}" data-region="${escapeHtml(
          reg
        )}">${escapeHtml(reg)}${cnt > 0 ? ` <span class="pill-count">${cnt}</span>` : ''}</button>`;
      }),
    ];
    els.regionPills.innerHTML = pills.join('');
  }

  function renderMunicipalitySelect() {
    const sources = (state.data?.sources || []).filter(
      (s) => state.includeMetro || s.tier !== 'metro'
    );
    const filteredSources =
      state.region === 'ALL' ? sources : sources.filter((s) => s.region === state.region);

    const currentVal = state.municipalityId;
    const options = [
      `<option value="ALL">${
        state.region === 'ALL' ? '전국 지자체' : `${escapeHtml(state.region)} 전체`
      } (${filteredSources.length}곳)</option>`,
      ...filteredSources.map((s) => {
        const prefix = state.region === 'ALL' ? `[${s.region}] ` : '';
        return `<option value="${escapeHtml(s.id)}">${escapeHtml(prefix + s.name)}</option>`;
      }),
    ];
    els.municipalitySelect.innerHTML = options.join('');

    if (filteredSources.some((s) => s.id === currentVal)) {
      els.municipalitySelect.value = currentVal;
    } else {
      state.municipalityId = 'ALL';
      els.municipalitySelect.value = 'ALL';
    }
  }

  function renderSourceRegionOptions() {
    const regions = getRegions();
    const current = state.sourceRegionFilter;
    els.sourceRegionSelect.innerHTML = [
      '<option value="ALL">전국 17개 시·도</option>',
      ...regions.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`),
    ].join('');
    els.sourceRegionSelect.value = regions.includes(current) ? current : 'ALL';
  }

  const SOURCE_STATUS = {
    ok: { label: '직접 수집', dot: 'is-ok', note: '' },
    partial: { label: '최신 목록', dot: 'is-partial', note: '최신 공고 목록 중심으로 수집 중' },
    eum: { label: '토지이음 연계', dot: 'is-eum', note: '토지이음 연계로 고시·공고를 보완 수집 중' },
    error: { label: '점검 중', dot: 'is-error', note: '일시 점검 중 · 다음 회차에 자동 재수집' },
  };

  function renderSourcesGrid() {
    const allSources = state.data?.sources || [];
    const directTotal = allSources.filter((s) => s.status === 'ok' || s.status === 'partial').length;
    const eumTotal = allSources.filter((s) => s.status === 'eum').length;
    const errTotal = allSources.filter((s) => s.status === 'error').length;

    els.sourceStatusTabs.querySelectorAll('[data-sstatus]').forEach((btn) => {
      const k = btn.dataset.sstatus;
      btn.classList.toggle('is-active', state.sourceStatusFilter === k);
      if (k === 'ALL') btn.textContent = `전체 ${allSources.length}`;
      else if (k === 'direct') btn.textContent = `직접 수집 ${directTotal}`;
      else if (k === 'eum') btn.textContent = `토지이음 연계 ${eumTotal}`;
      else if (k === 'error') btn.textContent = `점검 중 ${errTotal}`;
    });

    const sq = state.sourceSearch.trim().toLowerCase();
    const filtered = allSources.filter((s) => {
      if (state.sourceRegionFilter !== 'ALL' && s.region !== state.sourceRegionFilter) return false;
      if (state.sourceStatusFilter === 'direct' && s.status !== 'ok' && s.status !== 'partial') return false;
      if (state.sourceStatusFilter === 'eum' && s.status !== 'eum') return false;
      if (state.sourceStatusFilter === 'error' && s.status !== 'error') return false;
      if (sq && !`${s.region} ${s.name}`.toLowerCase().includes(sq)) return false;
      return true;
    });

    if (filtered.length === 0) {
      els.sourcesGrid.innerHTML = '<p class="sources-empty">조건에 맞는 지자체가 없습니다.</p>';
      return;
    }

    els.sourcesGrid.innerHTML = filtered
      .map((s) => {
        const status = SOURCE_STATUS[s.status] || SOURCE_STATUS.error;
        const noteClass = s.status === 'error' ? 'source-err-msg' : 'source-note-msg';
        return `
          <div class="source-item" data-source-id="${escapeHtml(s.id)}">
            <div class="source-item-top">
              <span class="source-name">
                <span class="status-dot ${status.dot}"></span>
                <span class="source-reg-tag">${escapeHtml(s.region)}</span>
                ${escapeHtml(s.name)}
              </span>
              <a
                class="source-ext"
                href="${escapeHtml(s.endpoint || s.homepage)}"
                target="_blank"
                rel="noopener noreferrer"
                onclick="event.stopPropagation()"
              >원본 ↗</a>
            </div>
            <div class="source-meta">
              <span>수집 ${s.count}건</span>
              <span>${status.label}</span>
            </div>
            ${status.note ? `<div class="${noteClass}">${escapeHtml(status.note)}</div>` : ''}
          </div>
        `;
      })
      .join('');
  }

  function formatMuniLabel(notice) {
    if (!notice.region || notice.municipality.startsWith(notice.region)) {
      return notice.municipality;
    }
    return `${notice.region} · ${notice.municipality}`;
  }

  function renderNoticeList() {
    const filtered = getFilteredNotices();
    const visible = filtered.slice(0, state.visibleCount);
    const highlightTerms = parseSearchGroups(state.search).flat();

    const modeLabel = state.mode === 'bookmarks' ? '북마크 저장함' : '전체 고시·공고';
    const regionTag = state.region !== 'ALL' ? ` · ${escapeHtml(state.region)}` : '';
    els.resultsSummary.innerHTML = `${modeLabel}${regionTag} <strong>${filtered.length.toLocaleString(
      'ko-KR'
    )}건</strong>`;

    if (filtered.length === 0) {
      els.noticeTableBody.innerHTML = '';
      els.noticeCardList.innerHTML = '';
      els.emptyState.hidden = false;
      els.loadMoreWrap.hidden = true;

      if (state.data && state.data.notices.length === 0) {
        els.emptyTitle.textContent = '아직 수집된 고시·공고 데이터가 없습니다.';
        els.emptyDesc.textContent = '잠시 후 다시 확인해 주세요.';
      } else {
        els.emptyTitle.textContent = '조건에 맞는 고시·공고가 없습니다.';
        els.emptyDesc.textContent = '지역·기간 필터나 검색어를 조정해 보세요.';
      }
      return;
    }

    els.emptyState.hidden = true;

    els.noticeTableBody.innerHTML = visible
      .map((n) => {
        const saved = state.bookmarks.has(n.id);
        const fresh = isNewNotice(n);
        const badges = fresh ? '<span class="tag-new">NEW</span>' : '';

        return `
          <tr>
            <td class="col-star">
              <button
                type="button"
                class="star-btn ${saved ? 'is-saved' : ''}"
                data-bookmark-id="${escapeHtml(n.id)}"
                aria-label="북마크 토글"
                title="${saved ? '북마크 해제' : '북마크 저장'}"
              >${saved ? '★' : '☆'}</button>
            </td>
            <td class="col-muni">
              <span class="muni-badge ${n.tier === 'metro' ? 'is-metro' : ''}">${escapeHtml(
                formatMuniLabel(n)
              )}</span>
            </td>
            <td class="col-no">${escapeHtml(n.noticeNo || '-')}</td>
            <td class="col-title">
              <a
                class="notice-title-link"
                href="${escapeHtml(n.url)}"
                target="_blank"
                rel="noopener noreferrer"
              >${highlightText(n.title, highlightTerms)}</a>
              ${badges ? `<span class="notice-badges">${badges}</span>` : ''}
            </td>
            <td class="col-dept">${escapeHtml(n.department || '-')}</td>
            <td class="col-date">${escapeHtml(n.date || '-')}</td>
          </tr>
        `;
      })
      .join('');

    els.noticeCardList.innerHTML = visible
      .map((n) => {
        const saved = state.bookmarks.has(n.id);
        const fresh = isNewNotice(n);
        const badges = fresh ? '<span class="tag-new">NEW</span>' : '';

        return `
          <article class="notice-card">
            <div class="notice-card-top">
              <div class="notice-card-left">
                <span class="muni-badge ${n.tier === 'metro' ? 'is-metro' : ''}">${escapeHtml(
                  formatMuniLabel(n)
                )}</span>
                ${badges}
              </div>
              <button
                type="button"
                class="star-btn ${saved ? 'is-saved' : ''}"
                data-bookmark-id="${escapeHtml(n.id)}"
                aria-label="북마크 토글"
              >${saved ? '★' : '☆'}</button>
            </div>
            <a
              class="notice-card-title"
              href="${escapeHtml(n.url)}"
              target="_blank"
              rel="noopener noreferrer"
            >${highlightText(n.title, highlightTerms)}</a>
            <div class="notice-card-meta">
              <span>${escapeHtml([n.noticeNo, n.department].filter(Boolean).join(' · ') || '-')}</span>
              <span class="notice-card-date">${escapeHtml(n.date || '-')}</span>
            </div>
          </article>
        `;
      })
      .join('');

    const remaining = filtered.length - visible.length;
    if (remaining > 0) {
      els.loadMoreWrap.hidden = false;
      els.loadMoreBtn.textContent = `더 보기 (${remaining.toLocaleString('ko-KR')}건 남음)`;
    } else {
      els.loadMoreWrap.hidden = true;
    }
  }

  function renderAll() {
    renderStatsAndTabs();
    renderRegionPills();
    renderMunicipalitySelect();
    renderSourceRegionOptions();
    renderSourcesGrid();
    renderNoticeList();
  }

  function exportCsv() {
    const rows = getFilteredNotices();
    if (rows.length === 0) {
      alert('내보낼 공고가 없습니다.');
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
    a.download = `전국_지자체_고시공고_${getTodayKst()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function bindEvents() {
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.seg-btn').forEach((b) => {
          b.classList.remove('is-active');
          b.setAttribute('aria-selected', 'false');
        });
        btn.classList.add('is-active');
        btn.setAttribute('aria-selected', 'true');
        state.mode = btn.dataset.mode;
        state.visibleCount = PAGE_SIZE;
        renderRegionPills();
        renderNoticeList();
      });
    });

    els.includeMetroCheckbox.addEventListener('change', (e) => {
      state.includeMetro = e.target.checked;
      state.visibleCount = PAGE_SIZE;
      renderAll();
    });

    els.regionPills.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-region]');
      if (!pill) return;
      state.region = pill.dataset.region;
      state.municipalityId = 'ALL';
      state.visibleCount = PAGE_SIZE;
      renderRegionPills();
      renderMunicipalitySelect();
      renderNoticeList();
    });

    els.municipalitySelect.addEventListener('change', (e) => {
      state.municipalityId = e.target.value;
      state.visibleCount = PAGE_SIZE;
      renderNoticeList();
    });

    els.periodSelect.addEventListener('change', (e) => {
      state.periodDays = e.target.value;
      state.visibleCount = PAGE_SIZE;
      renderNoticeList();
    });

    els.sortSelect.addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderNoticeList();
    });

    let searchTimer = null;
    els.searchInput.addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.search = e.target.value;
        state.visibleCount = PAGE_SIZE;
        renderNoticeList();
      }, 150);
    });

    const handleBookmarkClick = (e) => {
      const btn = e.target.closest('[data-bookmark-id]');
      if (!btn) return;
      const id = btn.dataset.bookmarkId;
      if (state.bookmarks.has(id)) {
        state.bookmarks.delete(id);
      } else {
        state.bookmarks.add(id);
      }
      saveStoredBookmarks();
      renderStatsAndTabs();
      renderRegionPills();
      renderNoticeList();
    };
    els.noticeTableBody.addEventListener('click', handleBookmarkClick);
    els.noticeCardList.addEventListener('click', handleBookmarkClick);

    els.toggleSourcesBtn.addEventListener('click', () => {
      els.sourcesPanel.hidden = !els.sourcesPanel.hidden;
    });
    els.closeSourcesBtn.addEventListener('click', () => {
      els.sourcesPanel.hidden = true;
    });

    els.sourceStatusTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sstatus]');
      if (!btn) return;
      state.sourceStatusFilter = btn.dataset.sstatus;
      renderSourcesGrid();
    });

    els.sourceRegionSelect.addEventListener('change', (e) => {
      state.sourceRegionFilter = e.target.value;
      renderSourcesGrid();
    });

    let srcSearchTimer = null;
    els.sourceSearchInput.addEventListener('input', (e) => {
      clearTimeout(srcSearchTimer);
      srcSearchTimer = setTimeout(() => {
        state.sourceSearch = e.target.value;
        renderSourcesGrid();
      }, 120);
    });

    els.sourcesGrid.addEventListener('click', (e) => {
      const item = e.target.closest('[data-source-id]');
      if (!item) return;
      const id = item.dataset.sourceId;
      const source = (state.data?.sources || []).find((s) => s.id === id);
      if (!source) return;
      if (source.tier === 'metro') {
        state.includeMetro = true;
        els.includeMetroCheckbox.checked = true;
      }
      state.region = source.region || 'ALL';
      state.municipalityId = id;
      state.visibleCount = PAGE_SIZE;
      renderRegionPills();
      renderMunicipalitySelect();
      renderNoticeList();
      els.sourcesPanel.hidden = true;
    });

    els.clearFiltersBtn.addEventListener('click', () => {
      state.region = 'ALL';
      state.municipalityId = 'ALL';
      state.periodDays = 'ALL';
      state.search = '';
      els.searchInput.value = '';
      els.periodSelect.value = 'ALL';
      renderAll();
    });

    els.loadMoreBtn.addEventListener('click', () => {
      state.visibleCount += PAGE_SIZE;
      renderNoticeList();
    });

    els.exportCsvBtn.addEventListener('click', exportCsv);
  }

  async function init() {
    bindEvents();
    try {
      const res = await fetch(`./data/notices.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      els.footerMeta.textContent = state.data?.summary
        ? `전국 17개 시·도 · 기초 ${state.data.summary.basicMunicipalities}곳 + 광역 ${
            state.data.summary.totalMunicipalities - state.data.summary.basicMunicipalities
          }곳`
        : '';
      renderAll();
    } catch (err) {
      els.updatedAtText.textContent = '데이터 로드 실패';
      els.syncBadge.classList.add('is-warn');
      els.resultsSummary.textContent = `데이터 파일을 불러오지 못했습니다 (${err.message})`;
      els.emptyState.hidden = false;
    }
  }

  init();
})();
