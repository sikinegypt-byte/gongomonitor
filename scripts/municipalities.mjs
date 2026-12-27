export const DEFAULT_KEYWORDS = String(process.env.ARCHIVE_KEYWORDS || '')
  .split(/[,，\n]+/)
  .map((s) => s.trim())
  .filter(Boolean);

export const REGIONS = [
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

const REGION_TO_SHARD = {
  서울: 'seoul-incheon',
  인천: 'seoul-incheon',
  경기: 'gyeonggi',
  대전: 'chungcheong-gangwon',
  세종: 'chungcheong-gangwon',
  충북: 'chungcheong-gangwon',
  충남: 'chungcheong-gangwon',
  강원: 'chungcheong-gangwon',
  부산: 'busan-daegu-ulsan',
  대구: 'busan-daegu-ulsan',
  울산: 'busan-daegu-ulsan',
  경북: 'gyeongbuk-gyeongnam',
  경남: 'gyeongbuk-gyeongnam',
  광주: 'honam-jeju',
  전북: 'honam-jeju',
  전남: 'honam-jeju',
  제주: 'honam-jeju',
};

const saeolSource = (host, opts = {}) => ({
  type: 'saeol',
  host,
  protocol: opts.protocol || 'https',
  seCode: opts.seCode || '01,02,03,04,05,06',
  fallbackProtocols: opts.fallbackProtocols ?? ['http'],
});

function basicMuni(id, region, name, domains, opts = {}) {
  const domainList = Array.isArray(domains) ? domains : [domains];
  const homepage = opts.homepage || `https://www.${domainList[0]}`;
  const extraHosts = opts.saeolHosts || [];
  const hosts = [
    ...extraHosts,
    ...domainList.map((d) => (d.includes('eminwon') ? d : `eminwon.${d}`)),
  ];
  const uniqueHosts = [...new Set(hosts)];

  const sources = [];
  if (opts.preSources) sources.push(...opts.preSources);
  for (const h of uniqueHosts) {
    sources.push(
      saeolSource(h, {
        protocol: opts.protocol || 'https',
        fallbackProtocols: opts.fallbackProtocols ?? ['http'],
        seCode: opts.seCode || '01,02,03,04,05,06',
      })
    );
  }
  if (opts.postSources) sources.push(...opts.postSources);
  if (opts.discoverFallback !== false) {
    sources.push({ type: 'homepage-discover', url: homepage });
  }

  return {
    id,
    region,
    shard: REGION_TO_SHARD[region],
    name,
    tier: 'basic',
    homepage,
    sources,
  };
}

function seoulMuni(id, name, slug, homepageDomain, extraHosts = []) {
  const hostList = [
    ...extraHosts,
    `${slug}.eminwon.seoul.kr`,
    `eminwon.${homepageDomain}`,
  ];
  return basicMuni(id, '서울', name, homepageDomain, {
    homepage: `https://www.${homepageDomain}`,
    saeolHosts: hostList,
  });
}

function metroMuni(id, region, name, homepage, sources) {
  return {
    id,
    region,
    shard: REGION_TO_SHARD[region],
    name,
    tier: 'metro',
    homepage,
    sources,
  };
}

export const MUNICIPALITIES = [

  seoulMuni('seoul-jongno', '서울 종로구', 'jongno', 'jongno.go.kr'),
  seoulMuni('seoul-junggu', '서울 중구', 'junggu', 'junggu.seoul.kr', ['eminwon.junggu.seoul.kr']),
  seoulMuni('seoul-yongsan', '서울 용산구', 'yongsan', 'yongsan.go.kr'),
  seoulMuni('seoul-seongdong', '서울 성동구', 'sd', 'sd.go.kr'),
  seoulMuni('seoul-gwangjin', '서울 광진구', 'gwangjin', 'gwangjin.go.kr'),
  seoulMuni('seoul-ddm', '서울 동대문구', 'ddm', 'ddm.go.kr'),
  seoulMuni('seoul-jungnang', '서울 중랑구', 'jungnang', 'jungnang.go.kr'),
  basicMuni('seoul-sb', '서울', '서울 성북구', 'sb.go.kr', {
    saeolHosts: ['eminwon.sb.go.kr', 'seongbuk.eminwon.seoul.kr'],
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.sb.go.kr/www/selectEminwonList.do?key=6977',
        searchParam: 'searchKrwd',
      },
    ],
  }),
  seoulMuni('seoul-gangbuk', '서울 강북구', 'gangbuk', 'gangbuk.go.kr'),
  seoulMuni('seoul-dobong', '서울 도봉구', 'dobong', 'dobong.go.kr'),
  basicMuni('seoul-nowon', '서울', '서울 노원구', 'nowon.kr', {
    saeolHosts: ['nowon.eminwon.seoul.kr'],
    // 새올에 없는 공고가 누리집 게시판에만 올라오기도 해서 늘 함께 읽는다.
    postSources: [
      {
        type: 'generic-table',
        url: 'https://www.nowon.kr/www/user/bbs/BD_selectBbsList.do?q_bbsCode=1003&q_clCode=0&q_estnColumn1=11&q_ntceSiteCode=11&q_rowPerPage=50&q_searchKeyTy=sj___1002',
        searchParam: 'q_searchVal',
        alwaysSupplement: true,
      },
    ],
  }),
  seoulMuni('seoul-ep', '서울 은평구', 'eunpyeong', 'ep.go.kr', ['eminwon.ep.go.kr']),
  seoulMuni('seoul-sdm', '서울 서대문구', 'sdm', 'sdm.go.kr'),
  seoulMuni('seoul-mapo', '서울 마포구', 'mapo', 'mapo.go.kr'),
  basicMuni('seoul-yangcheon', '서울', '서울 양천구', 'yangcheon.go.kr', {
    protocol: 'http',
    fallbackProtocols: ['https'],
    saeolHosts: ['eminwon.yangcheon.go.kr', 'yangcheon.eminwon.seoul.kr'],
    preSources: [
      {
        type: 'generic-table',
        url: 'https://eminwon.yangcheon.go.kr/emwp/jsp/ofr/OfrNotAncmtLSub.jsp?not_ancmt_se_code=01,02,03,04,05',
      },
    ],
  }),
  seoulMuni('seoul-gangseo', '서울 강서구', 'gangseo', 'gangseo.seoul.kr'),
  seoulMuni('seoul-guro', '서울 구로구', 'guro', 'guro.go.kr'),
  seoulMuni('seoul-geumcheon', '서울 금천구', 'geumcheon', 'geumcheon.go.kr'),
  basicMuni('seoul-ydp', '서울', '서울 영등포구', 'ydp.go.kr', {
    saeolHosts: ['eminwon.ydp.go.kr', 'yeongdeungpo.eminwon.seoul.kr'],
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.ydp.go.kr/www/selectEminwonList.do?menuFlag=01&key=2851',
        searchParam: 'searchKrwd',
      },
    ],
  }),
  seoulMuni('seoul-dongjak', '서울 동작구', 'dongjak', 'dongjak.go.kr'),
  seoulMuni('seoul-gwanak', '서울 관악구', 'gwanak', 'gwanak.go.kr'),
  seoulMuni('seoul-seocho', '서울 서초구', 'seocho', 'seocho.go.kr'),
  basicMuni('seoul-gangnam', '서울', '서울 강남구', 'gangnam.go.kr', {
    saeolHosts: ['gangnam.eminwon.seoul.kr'],
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.gangnam.go.kr/notice/list.do?mid=ID05_040201',
        searchParam: 'keyWord',
      },
    ],
  }),
  basicMuni('seoul-songpa', '서울', '서울 송파구', 'songpa.go.kr', {
    saeolHosts: ['songpa.eminwon.seoul.kr'],
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.songpa.go.kr/www/sub.do?key=2776',
      },
    ],
  }),
  basicMuni('seoul-gangdong', '서울', '서울 강동구', 'gangdong.go.kr'),
  basicMuni('ic-junggu', '인천', '인천 영종구(중구)', ['yeongjong.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.yeongjong.go.kr/main/pst/list.do?pst_id=mn_pub_ntc',
      },
    ],
  }),
  basicMuni('ic-donggu', '인천', '인천 제물포구(동구)', ['jemulpo.go.kr'], {
    protocol: 'http',
    fallbackProtocols: ['https'],
  }),
  basicMuni('ic-michuhol', '인천', '인천 미추홀구', ['michuhol.go.kr', 'namgu.incheon.kr']),
  basicMuni('ic-yeonsu', '인천', '인천 연수구', ['yeonsu.go.kr']),
  basicMuni('ic-namdong', '인천', '인천 남동구', ['namdong.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.namdong.go.kr/main/eminwon/eminwonAnnounceList.do',
      },
    ],
  }),
  basicMuni('ic-bupyeong', '인천', '인천 부평구', ['icbp.go.kr']),
  basicMuni('ic-gyeyang', '인천', '인천 계양구', ['gyeyang.go.kr']),
  basicMuni('ic-seogu', '인천', '인천 서해구(서구)', ['seohae.go.kr', 'seo.incheon.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.seohae.go.kr/open_content/main/community/news/gosi.jsp',
      },
    ],
  }),
  basicMuni('ic-geomdan', '인천', '인천 검단구', ['geomdan.go.kr']),
  basicMuni('ic-ganghwa', '인천', '강화군', ['ganghwa.go.kr']),
  basicMuni('ic-ongjin', '인천', '옹진군', ['ongjin.go.kr']),
  basicMuni('gg-suwon', '경기', '수원시', ['suwon.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.suwon.go.kr/web/saeallOfr/BD_ofrList.do?q_currPage=1&q_searchKey=SJ',
        searchParam: 'q_searchVal',
      },
    ],
  }),
  basicMuni('gg-yongin', '경기', '용인시', ['yongin.go.kr']),
  basicMuni('gg-goyang', '경기', '고양시', ['goyang.go.kr']),
  basicMuni('gg-hwaseong', '경기', '화성시', ['hscity.go.kr']),
  basicMuni('gg-seongnam', '경기', '성남시', ['seongnam.go.kr']),
  basicMuni('gg-bucheon', '경기', '부천시', ['bucheon.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.bucheon.go.kr/site/program/gosi/list?menuid=148002003001',
      },
    ],
  }),
  basicMuni('gg-nyj', '경기', '남양주시', ['nyj.go.kr']),
  basicMuni('gg-ansan', '경기', '안산시', ['ansan.go.kr']),
  basicMuni('gg-pyeongtaek', '경기', '평택시', ['pyeongtaek.go.kr']),
  basicMuni('gg-anyang', '경기', '안양시', ['anyang.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.anyang.go.kr/main/selectEminwonList.do?key=4101&notAncmtSeCode=01,04',
        searchParam: 'searchKrwd',
      },
    ],
  }),
  basicMuni('gg-siheung', '경기', '시흥시', ['siheung.go.kr']),
  basicMuni('gg-paju', '경기', '파주시', ['paju.go.kr']),
  basicMuni('gg-gimpo', '경기', '김포시', ['gimpo.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.gimpo.go.kr/portal/ntfcPblancList.do?key=1004&cate_cd=1&searchCnd=not_ancmt_sj',
        searchParam: 'searchKrwd',
      },
    ],
  }),
  basicMuni('gg-uijeongbu', '경기', '의정부시', ['ui4u.go.kr']),
  basicMuni('gg-gwangju', '경기', '경기 광주시', ['gjcity.go.kr']),
  basicMuni('gg-hanam', '경기', '하남시', ['hanam.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.hanam.go.kr/sosik/selectGosiList.do?key=10055&not_ancmt_se_code=01,04',
        searchParam: 'searchKrwd',
      },
    ],
  }),
  basicMuni('gg-gwangmyeong', '경기', '광명시', ['gm.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.gm.go.kr/pt/user/nftcBbs/BD_selectNftcBbsList.do?q_nftcBbsCode=1001',
        searchParam: 'q_searchVal',
      },
    ],
  }),
  basicMuni('gg-gunpo', '경기', '군포시', ['gunpo.go.kr']),
  basicMuni('gg-yangju', '경기', '양주시', ['yangju.go.kr'], { protocol: 'http', fallbackProtocols: ['https'] }),
  basicMuni('gg-osan', '경기', '오산시', ['osan.go.kr']),
  basicMuni('gg-icheon', '경기', '이천시', ['icheon.go.kr']),
  basicMuni('gg-anseong', '경기', '안성시', ['anseong.go.kr']),
  basicMuni('gg-guri', '경기', '구리시', ['guri.go.kr']),
  basicMuni('gg-uiwang', '경기', '의왕시', ['uiwang.go.kr']),
  basicMuni('gg-pocheon', '경기', '포천시', ['pcs21.net', 'pocheon.go.kr'], { homepage: 'https://www.pocheon.go.kr' }),
  basicMuni('gg-yangpyeong', '경기', '양평군', ['yp21.go.kr']),
  basicMuni('gg-yeoju', '경기', '여주시', ['yeoju.go.kr']),
  basicMuni('gg-ddc', '경기', '동두천시', ['ddc.go.kr']),
  basicMuni('gg-gwacheon', '경기', '과천시', ['gccity.go.kr']),
  basicMuni('gg-gapyeong', '경기', '가평군', ['gp.go.kr']),
  basicMuni('gg-yeoncheon', '경기', '연천군', ['yeoncheon.go.kr']),
  basicMuni('dj-donggu', '대전', '대전 동구', 'donggu.go.kr', {
    postSources: [{ type: 'daejeon-hub', filterGu: '동구', alwaysSupplement: true }],
  }),
  basicMuni('dj-junggu', '대전', '대전 중구', 'djjunggu.go.kr', {
    postSources: [{ type: 'daejeon-hub', filterGu: '중구', alwaysSupplement: true }],
  }),
  basicMuni('dj-seogu', '대전', '대전 서구', 'seogu.go.kr', {
    postSources: [
      { type: 'daejeon-hub', filterGu: '서구', alwaysSupplement: true },
      {
        type: 'generic-table',
        url: 'https://www.seogu.go.kr/prog/saeolGosi/GOSI/kor/sub04_02_01/list.do',
      },
    ],
  }),
  basicMuni('dj-yuseong', '대전', '대전 유성구', 'yuseong.go.kr', {
    postSources: [
      {
        type: 'generic-table',
        url: 'https://www.yuseong.go.kr/prog/saeolGosi/GOSI/kor/sub04_02_01/list.do',
      },
      { type: 'daejeon-hub', filterGu: '유성구', alwaysSupplement: true },
    ],
  }),
  basicMuni('dj-daedeok', '대전', '대전 대덕구', 'daedeok.go.kr', {
    postSources: [{ type: 'daejeon-hub', filterGu: '대덕구', alwaysSupplement: true }],
  }),
  basicMuni('sejong', '세종', '세종시', 'sejong.go.kr'),
  basicMuni('cn-cheonan', '충남', '천안시', 'cheonan.go.kr', {
    seCode: '01,02,03,04,05',
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.cheonan.go.kr/prog/saeolGosi/GOSI/kor/sub02_02_01/list.do',
        searchParam: 'searchKeyword',
      },
    ],
  }),
  basicMuni('cn-gongju', '충남', '공주시', 'gongju.go.kr', {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.gongju.go.kr/prog/saeolGosi/GOSI_01/sub04_03_01/list.do',
        searchParam: 'searchKeyword',
      },
      {
        type: 'generic-table',
        url: 'https://www.gongju.go.kr/prog/saeolGosi/GOSI_03/sub04_03_03/list.do',
        searchParam: 'searchKeyword',
      },
    ],
  }),
  basicMuni('cn-boryeong', '충남', '보령시', 'brcn.go.kr', {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.brcn.go.kr/prog/eminwon/kor/BB/sub04_03_01/list.do',
        searchParam: 'searchKeyword',
      },
      {
        type: 'generic-table',
        url: 'https://tour.brcn.go.kr/prog/eminwon/kor/BB/sub07_30_05/list.do',
        searchParam: 'searchKeyword',
      },
    ],
  }),
  basicMuni('cn-asan', '충남', '아산시', 'asan.go.kr', {
    protocol: 'http',
    fallbackProtocols: ['https'],
    postSources: [
      {
        type: 'generic-table',
        url: 'https://asan.go.kr/main/cms/?no=482&m_mode=list&PageNo=1',
      },
    ],
  }),
  basicMuni('cn-seosan', '충남', '서산시', 'seosan.go.kr', {
    seCode: '01,04,06',
  }),
  basicMuni('cn-nonsan', '충남', '논산시', 'nonsan.go.kr', {
    saeolHosts: ['eminwon.nonsan21.net', 'eminwon.nonsan.go.kr'],
    protocol: 'http',
    fallbackProtocols: ['https'],
    seCode: '01,04,05,06',
    discoverFallback: true,
  }),
  basicMuni('cn-gyeryong', '충남', '계룡시', 'gyeryong.go.kr'),
  basicMuni('cn-dangjin', '충남', '당진시', 'dangjin.go.kr', {
    postSources: [
      {
        type: 'generic-table',
        url: 'https://www.dangjin.go.kr/kor/sub03_02_01_01.do',
      },
    ],
  }),
  basicMuni('cn-geumsan', '충남', '금산군', 'geumsan.go.kr', {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.geumsan.go.kr/kr/html/sub03/030302.html',
      },
    ],
  }),
  basicMuni('cn-buyeo', '충남', '부여군', 'buyeo.go.kr', {
    protocol: 'http',
    fallbackProtocols: ['https'],
  }),
  basicMuni('cn-seocheon', '충남', '서천군', 'seocheon.go.kr', {
    protocol: 'http',
    fallbackProtocols: ['https'],
  }),
  basicMuni('cn-cheongyang', '충남', '청양군', 'cheongyang.go.kr'),
  basicMuni('cn-hongseong', '충남', '홍성군', 'hongseong.go.kr', { discoverFallback: true }),
  basicMuni('cn-yesan', '충남', '예산군', 'yesan.go.kr', { discoverFallback: true }),
  basicMuni('cn-taean', '충남', '태안군', 'taean.go.kr', {
    seCode: '01,04',
    discoverFallback: true,
  }),
  basicMuni('cb-cheongju', '충북', '청주시', ['cheongju.go.kr'], {
    postSources: [
      {
        type: 'generic-table',
        url: 'https://one.cheongju.go.kr/view/wtnnc/wtnncList.html',
      },
    ],
  }),
  basicMuni('cb-chungju', '충북', '충주시', ['chungju.go.kr']),
  basicMuni('cb-jecheon', '충북', '제천시', ['jecheon.go.kr'], {
    saeolHosts: ['eminwon.jecheon.chungbuk.kr'],
    protocol: 'http',
    fallbackProtocols: ['https'],
  }),
  basicMuni('cb-boeun', '충북', '보은군', ['boeun.go.kr']),
  basicMuni('cb-okcheon', '충북', '옥천군', ['oc.go.kr'], { seCode: '01,02,03,04,06' }),
  basicMuni('cb-yeongdong', '충북', '영동군', ['yd21.go.kr']),
  basicMuni('cb-jeungpyeong', '충북', '증평군', ['jp.go.kr']),
  basicMuni('cb-jincheon', '충북', '진천군', ['jincheon.go.kr']),
  basicMuni('cb-goesan', '충북', '괴산군', ['goesan.go.kr']),
  basicMuni('cb-eumseong', '충북', '음성군', ['eumseong.go.kr']),
  basicMuni('cb-danyang', '충북', '단양군', ['danyang.go.kr']),
  basicMuni('gw-chuncheon', '강원', '춘천시', ['chuncheon.go.kr'], {
    preSources: [
      {
        type: 'chuncheon',
        url: 'https://www.chuncheon.go.kr/cityhall/administrative-info/notice-info/notice-announcement/',
      },
    ],
  }),
  basicMuni('gw-wonju', '강원', '원주시', ['wonju.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.wonju.go.kr/www/selectBbsNttList.do?bbsNo=141&key=217&pageUnit=40&searchCnd=SJ',
        searchParam: 'searchKrwd',
      },
      {
        type: 'generic-table',
        url: 'https://www.wonju.go.kr/www/selectBbsNttList.do?bbsNo=140&key=216&pageUnit=40&searchCnd=all',
        searchParam: 'searchKrwd',
      },
    ],
  }),
  basicMuni('gw-gangneung', '강원', '강릉시', ['gn.go.kr', 'gangneung.go.kr']),
  basicMuni('gw-donghae', '강원', '동해시', ['dh.go.kr']),
  basicMuni('gw-taebaek', '강원', '태백시', ['taebaek.go.kr']),
  basicMuni('gw-sokcho', '강원', '속초시', ['sokcho.go.kr']),
  basicMuni('gw-samcheok', '강원', '삼척시', ['samcheok.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.samcheok.go.kr/media/00084/00095.web',
        searchParam: 'sstring',
      },
    ],
  }),
  basicMuni('gw-hongcheon', '강원', '홍천군', ['hongcheon.go.kr']),
  basicMuni('gw-hoengseong', '강원', '횡성군', ['hsg.go.kr']),
  basicMuni('gw-yeongwol', '강원', '영월군', ['yw.go.kr']),
  basicMuni('gw-pyeongchang', '강원', '평창군', ['pc.go.kr']),
  basicMuni('gw-jeongseon', '강원', '정선군', ['jeongseon.go.kr']),
  basicMuni('gw-cheorwon', '강원', '철원군', ['cwg.go.kr']),
  basicMuni('gw-hwacheon', '강원', '화천군', ['ihc.go.kr']),
  basicMuni('gw-yanggu', '강원', '양구군', ['yanggu.go.kr']),
  basicMuni('gw-inje', '강원', '인제군', ['inje.go.kr']),
  basicMuni('gw-goseong', '강원', '강원 고성군', ['gwgs.go.kr']),
  basicMuni('gw-yangyang', '강원', '양양군', ['yangyang.go.kr']),
  basicMuni('bs-junggu', '부산', '부산 중구', ['bsjunggu.go.kr']),
  basicMuni('bs-seogu', '부산', '부산 서구', ['bsseogu.go.kr']),
  basicMuni('bs-donggu', '부산', '부산 동구', ['bsdonggu.go.kr']),
  basicMuni('bs-yeongdo', '부산', '부산 영도구', ['yeongdo.go.kr']),
  basicMuni('bs-busanjin', '부산', '부산 부산진구', ['busanjin.go.kr']),
  basicMuni('bs-dongnae', '부산', '부산 동래구', ['dongnae.go.kr']),
  basicMuni('bs-namgu', '부산', '부산 남구', ['bsnamgu.go.kr']),
  basicMuni('bs-bukgu', '부산', '부산 북구', ['bsbukgu.go.kr']),
  basicMuni('bs-haeundae', '부산', '부산 해운대구', ['haeundae.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.haeundae.go.kr/index.do?menuCd=DOM_000000104001002000',
      },
    ],
  }),
  basicMuni('bs-saha', '부산', '부산 사하구', ['saha.go.kr'], { protocol: 'http', fallbackProtocols: ['https'] }),
  basicMuni('bs-geumjeong', '부산', '부산 금정구', ['geumjeong.go.kr']),
  basicMuni('bs-gangseo', '부산', '부산 강서구', ['bsgangseo.go.kr']),
  basicMuni('bs-yeonje', '부산', '부산 연제구', ['yeonje.go.kr']),
  basicMuni('bs-suyeong', '부산', '부산 수영구', ['suyeong.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.suyeong.go.kr/index.suyeong?menuCd=DOM_000000103001002001',
      },
    ],
  }),
  basicMuni('bs-sasang', '부산', '부산 사상구', ['sasang.go.kr']),
  basicMuni('bs-gijang', '부산', '기장군', ['gijang.go.kr']),
  basicMuni('dg-junggu', '대구', '대구 중구', ['jung.daegu.kr']),
  basicMuni('dg-donggu', '대구', '대구 동구', ['dong.daegu.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.dong.daegu.kr/portal/saeol/gosi/list.do?mid=0201020000',
      },
    ],
  }),
  basicMuni('dg-seogu', '대구', '대구 서구', ['dgs.go.kr', 'seo.daegu.kr']),
  basicMuni('dg-namgu', '대구', '대구 남구', ['nam.daegu.kr']),
  basicMuni('dg-bukgu', '대구', '대구 북구', ['buk.daegu.kr']),
  basicMuni('dg-suseong', '대구', '대구 수성구', ['suseong.kr', 'suseong.daegu.kr']),
  basicMuni('dg-dalseo', '대구', '대구 달서구', ['dalseo.daegu.kr']),
  basicMuni('dg-dalseong', '대구', '달성군', ['dalseong.daegu.kr']),
  basicMuni('dg-gunwi', '대구', '군위군', ['gunwi.go.kr']),
  basicMuni('us-junggu', '울산', '울산 중구', ['junggu.ulsan.kr']),
  basicMuni('us-namgu', '울산', '울산 남구', ['ulsannamgu.go.kr']),
  basicMuni('us-donggu', '울산', '울산 동구', ['donggu.ulsan.kr']),
  basicMuni('us-bukgu', '울산', '울산 북구', ['bukgu.ulsan.kr']),
  basicMuni('us-ulju', '울산', '울주군', ['ulju.ulsan.kr']),
  basicMuni('gb-pohang', '경북', '포항시', ['pohang.go.kr', 'ipohang.org']),
  basicMuni('gb-gyeongju', '경북', '경주시', ['gyeongju.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.gyeongju.go.kr/open_content/ko/page.do?mnu_uid=423',
        searchParam: 'srchKeyword',
      },
    ],
  }),
  basicMuni('gb-gimcheon', '경북', '김천시', ['gc.go.kr', 'gimcheon.go.kr']),
  basicMuni('gb-andong', '경북', '안동시', ['andong.go.kr']),
  basicMuni('gb-gumi', '경북', '구미시', ['gumi.go.kr']),
  basicMuni('gb-yeongju', '경북', '영주시', ['yeongju.go.kr']),
  basicMuni('gb-yeongcheon', '경북', '영천시', ['yc.go.kr'], {
    protocol: 'http',
    fallbackProtocols: ['https'],
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.yc.go.kr/portal/contents.do?mId=0301040000',
      },
    ],
  }),
  basicMuni('gb-sangju', '경북', '상주시', ['sangju.go.kr']),
  basicMuni('gb-mungyeong', '경북', '문경시', ['gbmg.go.kr'], { protocol: 'http', fallbackProtocols: ['https'] }),
  basicMuni('gb-gyeongsan', '경북', '경산시', ['gbgs.go.kr']),
  basicMuni('gb-uiseong', '경북', '의성군', ['usc.go.kr']),
  basicMuni('gb-cheongsong', '경북', '청송군', ['cs.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.cs.go.kr/countyOffice/00002770/00002890.web',
      },
    ],
  }),
  basicMuni('gb-yeongyang', '경북', '영양군', ['yyg.go.kr']),
  basicMuni('gb-yeongdeok', '경북', '영덕군', ['yd.go.kr']),
  basicMuni('gb-cheongdo', '경북', '청도군', ['cheongdo.go.kr']),
  basicMuni('gb-goryeong', '경북', '고령군', ['goryeong.go.kr']),
  basicMuni('gb-seongju', '경북', '성주군', ['sj.go.kr']),
  basicMuni('gb-chilgok', '경북', '칠곡군', ['chilgok.go.kr']),
  basicMuni('gb-yecheon', '경북', '예천군', ['ycg.kr', 'yecheon.go.kr']),
  basicMuni('gb-bonghwa', '경북', '봉화군', ['bonghwa.go.kr']),
  basicMuni('gb-uljin', '경북', '울진군', ['uljin.go.kr']),
  basicMuni('gb-ulleung', '경북', '울릉군', ['ulleung.go.kr']),
  basicMuni('gn-changwon', '경남', '창원시', ['changwon.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.changwon.go.kr/cwportal/10310/10438/10439.web',
      },
    ],
  }),
  basicMuni('gn-jinju', '경남', '진주시', ['jinju.go.kr']),
  basicMuni('gn-tongyeong', '경남', '통영시', ['tongyeong.go.kr']),
  basicMuni('gn-sacheon', '경남', '사천시', ['sacheon.go.kr']),
  basicMuni('gn-gimhae', '경남', '김해시', ['gimhae.go.kr']),
  basicMuni('gn-miryang', '경남', '밀양시', ['miryang.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.miryang.go.kr/web/eMinwonList.do?mnNo=20903000000&searchCateId=01,02,03,04,05&searchCnd=0',
        searchParam: 'searchWrd',
      },
    ],
  }),
  basicMuni('gn-geoje', '경남', '거제시', ['geoje.go.kr']),
  basicMuni('gn-yangsan', '경남', '양산시', ['yangsan.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.yangsan.go.kr/portal/saeol/gosi/list.do?mid=0102010000',
      },
    ],
  }),
  basicMuni('gn-uiryeong', '경남', '의령군', ['uiryeong.go.kr']),
  basicMuni('gn-haman', '경남', '함안군', ['haman.go.kr']),
  basicMuni('gn-changnyeong', '경남', '창녕군', ['cng.go.kr']),
  basicMuni('gn-goseong', '경남', '경남 고성군', ['goseong.go.kr']),
  basicMuni('gn-namhae', '경남', '남해군', ['namhae.go.kr']),
  basicMuni('gn-hadong', '경남', '하동군', ['hadong.go.kr']),
  basicMuni('gn-sancheong', '경남', '산청군', ['sancheong.go.kr']),
  basicMuni('gn-hamyang', '경남', '함양군', ['hygn.go.kr']),
  basicMuni('gn-geochang', '경남', '거창군', ['geochang.go.kr']),
  basicMuni('gn-hapcheon', '경남', '합천군', ['hc.go.kr']),
  basicMuni('gj-donggu', '광주', '광주 동구', ['donggu.kr']),
  basicMuni('gj-seogu', '광주', '광주 서구', ['seogu.gwangju.kr']),
  basicMuni('gj-namgu', '광주', '광주 남구', ['namgu.gwangju.kr']),
  basicMuni('gj-bukgu', '광주', '광주 북구', ['bukgu.gwangju.kr']),
  basicMuni('gj-gwangsan', '광주', '광주 광산구', ['gwangsan.go.kr']),
  basicMuni('jb-jeonju', '전북', '전주시', ['jeonju.go.kr']),
  basicMuni('jb-gunsan', '전북', '군산시', ['gunsan.go.kr']),
  basicMuni('jb-iksan', '전북', '익산시', ['iksan.go.kr'], { seCode: '01,02,03,04,05' }),
  basicMuni('jb-jeongeup', '전북', '정읍시', ['jeongeup.go.kr']),
  basicMuni('jb-namwon', '전북', '남원시', ['namwon.go.kr']),
  basicMuni('jb-gimje', '전북', '김제시', ['gimje.go.kr']),
  basicMuni('jb-wanju', '전북', '완주군', ['wanju.go.kr']),
  basicMuni('jb-jinan', '전북', '진안군', ['jinan.go.kr']),
  basicMuni('jb-muju', '전북', '무주군', ['muju.go.kr']),
  basicMuni('jb-jangsu', '전북', '장수군', ['jangsu.go.kr']),
  basicMuni('jb-imsil', '전북', '임실군', ['imsil.go.kr']),
  basicMuni('jb-sunchang', '전북', '순창군', ['sunchang.go.kr']),
  basicMuni('jb-gochang', '전북', '고창군', ['gochang.go.kr']),
  basicMuni('jb-buan', '전북', '부안군', ['buan.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.buan.go.kr/board/list.buan?boardId=BBS_0000054&menuCd=DOM_000000103001003000&paging=ok&startPage=1',
        searchParam: 'keyword',
      },
    ],
  }),
  basicMuni('jn-mokpo', '전남', '목포시', ['mokpo.go.kr']),
  basicMuni('jn-yeosu', '전남', '여수시', ['yeosu.go.kr']),
  basicMuni('jn-suncheon', '전남', '순천시', ['suncheon.go.kr']),
  basicMuni('jn-naju', '전남', '나주시', ['naju.go.kr']),
  basicMuni('jn-gwangyang', '전남', '광양시', ['gwangyang.go.kr'], {
    preSources: [
      {
        type: 'generic-table',
        url: 'https://gwangyang.go.kr/saeol/gosi.es?mid=a11005010000',
      },
      {
        type: 'generic-table',
        url: 'https://gwangyang.go.kr/saeol/gosi.es?mid=a11005020000',
      },
    ],
  }),
  basicMuni('jn-damyang', '전남', '담양군', ['damyang.go.kr'], {
    preSources: [
      {
        type: 'damyang',
        url: 'https://www.damyang.go.kr/eminwon/searchList?domainId=DOM_0000001',
      },
    ],
  }),
  basicMuni('jn-gokseong', '전남', '곡성군', ['gokseong.go.kr']),
  basicMuni('jn-gurye', '전남', '구례군', ['gurye.go.kr']),
  basicMuni('jn-goheung', '전남', '고흥군', ['goheung.go.kr']),
  basicMuni('jn-boseong', '전남', '보성군', ['boseong.go.kr']),
  basicMuni('jn-hwasun', '전남', '화순군', ['hwasun.go.kr']),
  basicMuni('jn-jangheung', '전남', '장흥군', ['jangheung.go.kr']),
  basicMuni('jn-gangjin', '전남', '강진군', ['gangjin.go.kr']),
  basicMuni('jn-haenam', '전남', '해남군', ['haenam.go.kr']),
  basicMuni('jn-yeongam', '전남', '영암군', ['yeongam.go.kr']),
  basicMuni('jn-muan', '전남', '무안군', ['muan.go.kr']),
  basicMuni('jn-hampyeong', '전남', '함평군', ['hampyeong.go.kr']),
  basicMuni('jn-yeonggwang', '전남', '영광군', ['yeonggwang.go.kr'], {
    preSources: [
      {
        type: 'yeonggwang',
        url: 'https://www.yeonggwang.go.kr/www/bbs/11',
      },
    ],
  }),
  basicMuni('jn-jangseong', '전남', '장성군', ['jangseong.go.kr']),
  basicMuni('jn-wando', '전남', '완도군', ['wando.go.kr'], {
    protocol: 'http',
    fallbackProtocols: ['https'],
    preSources: [
      {
        type: 'generic-table',
        url: 'https://www.wando.go.kr/wando/sub.cs?m=318',
        searchParam: 'search_word',
      },
    ],
  }),
  basicMuni('jn-jindo', '전남', '진도군', ['jindo.go.kr']),
  basicMuni('jn-shinan', '전남', '신안군', ['shinan.go.kr']),
  basicMuni('jj-jeju', '제주', '제주시', ['jejusi.go.kr'], {
    saeolHosts: ['eminwon.jejusi.go.kr'],
    seCode: '01,04',
  }),
  basicMuni('jj-seogwipo', '제주', '서귀포시', ['seogwipo.go.kr'], {
    seCode: '01,04,07',
  }),
  metroMuni('seoul-metro', '서울', '서울특별시', 'https://www.seoul.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.seoul.go.kr/news/news_notice.do',
    },
  ]),
  metroMuni('bs-metro', '부산', '부산광역시', 'https://www.busan.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.busan.go.kr/nbgosi',
    },
  ]),
  metroMuni('dg-metro', '대구', '대구광역시', 'https://www.daegu.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.daegu.go.kr/index.do?menu_id=00940170&menu_link=/front/daeguSidoGosi/daeguSidoGosiList.do',
      searchParam: 'searchTitle',
    },
  ]),
  metroMuni('us-metro', '울산', '울산광역시', 'https://www.ulsan.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.ulsan.go.kr/u/rep/transfer/notice/list.ulsan?mId=001004002000000000',
    },
  ]),
  metroMuni('gg-metro', '경기', '경기도', 'https://www.gg.go.kr', [
    {
      type: 'gyeonggi',
      url: 'https://www.gg.go.kr/bbs/board.do?bsIdx=469&menuId=1547',
    },
  ]),
  metroMuni('gw-metro', '강원', '강원특별자치도', 'https://www.gwd.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.gwd.go.kr/portal/bulletin/notification?searchCondition=TITLE',
      searchParam: 'searchKeyword',
    },
  ]),
  metroMuni('cb-metro', '충북', '충청북도', 'https://www.chungbuk.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.chungbuk.go.kr/www/selectGosiPblancList.do?key=422',
    },
  ]),
  metroMuni('jb-metro', '전북', '전북특별자치도', 'https://www.jeonbuk.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.jeonbuk.go.kr/board/list.jeonbuk?boardId=BBS_0000129&menuCd=DOM_000000102002000000&searchType=DATA_TITLE',
      searchParam: 'keyword',
    },
  ]),
  metroMuni('jn-metro', '전남', '전남광주통합특별시', 'https://www.jeonnam-gwangju.go.kr', [
    {
      type: 'chungnam-sap',
      url: 'https://sido.jeonnam.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchList&flag=gosiGL&svp=Y',
      searchParam: 'searchWord',
    },
  ]),
  metroMuni('gb-metro', '경북', '경상북도', 'https://www.gb.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.gb.go.kr/page/link.do?mn=10109&pageNo=67',
    },
  ]),
  metroMuni('ic-metro', '인천', '인천광역시', 'https://www.incheon.go.kr', [
    {
      type: 'chungnam-sap',
      url: 'https://announce.incheon.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchList&flag=gosiGL&svp=Y&sido=ic',
      searchParam: 'searchWord',
    },
  ]),
  metroMuni('dj-metro', '대전', '대전광역시', 'https://www.daejeon.go.kr', [
    {
      type: 'generic-table',
      url: 'https://www.daejeon.go.kr/drh/drhGosiList.do?gosigbn=A&menuSeq=1908',
      searchParam: 'title',
    },
    {
      type: 'generic-table',
      url: 'https://www.daejeon.go.kr/drh/drhGosiList.do?gosigbn=N&menuSeq=1907',
      searchParam: 'title',
    },
  ]),
  metroMuni('cn-metro', '충남', '충청남도', 'https://www.chungnam.go.kr', [
    {
      type: 'chungnam-sap',
      url: 'https://minwon.chungnam.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchList&flag=gosiGL&svp=Y&sido=cn',
      searchParam: 'searchWord',
    },
  ]),
  metroMuni('gn-metro', '경남', '경상남도', 'https://www.gyeongnam.go.kr', [
    {
      type: 'chungnam-sap',
      url: 'https://minwon.gyeongnam.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchList&flag=gosiGL&svp=Y&sido=gn',
      searchParam: 'searchWord',
    },
  ]),
  metroMuni('jj-metro', '제주', '제주특별자치도', 'https://www.jeju.go.kr', [
    {
      type: 'chungnam-sap',
      url: 'https://sido.jeju.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchList&flag=gosiGL&svp=Y&sido=',
      searchParam: 'searchWord',
    },
    {
      type: 'chungnam-sap',
      url: 'http://sido.jeju.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchList&flag=gosiGL&svp=Y&sido=',
      searchParam: 'searchWord',
    },
  ]),
];

/** 고시공고 게시판이 아니어서 읽지 않는 곳. 앞서 모은 공고에서도 뺀다. */
const OTHER_BOARDS = [
  /^https?:\/\/www\.seosan\.go\.kr\/www\/selectBbsNtt\w+\.do\?(?:.*&)?bbsNo=103(?:&|$)/,
  /^https?:\/\/www\.jinan\.go\.kr\/board\/\w+\.jinan\?(?:.*&)?boardId=BBS_0000140(?:&|$)/,
  /^https?:\/\/www\.yongin\.go\.kr\/user\/bbs\/BD_selectBbs\w*\.do\?(?:.*&)?q_bbsCode=(?:1001|1170)(?:&|$)/,
  /^https?:\/\/www\.chungju\.go\.kr\/www\/selectBbsNtt\w+\.do\?(?:.*&)?bbsNo=289(?:&|$)/,
  /^https?:\/\/www\.gumi\.go\.kr\/portal\/board\/post\/\w+\.do\?(?:.*&)?bcIdx=153(?:&|$)/,
];

export const isOtherBoard = (url = '') => OTHER_BOARDS.some((re) => re.test(url));
