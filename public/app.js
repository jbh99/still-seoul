/* 아직서울 초안 화면. 서버(/api/*)가 서울 열린데이터광장에서 받아 온 자료를 "지금 시각" 기준으로 보여 준다. */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DOW = ['일', '월', '화', '수', '목', '금', '토'];
  // 서울 지하철 노선 색
  const LINE_COLOR = { 1: '#0052a4', 2: '#00a84d', 3: '#ef7c1c', 4: '#00a5de', 5: '#996cac', 6: '#cd7c2f', 7: '#747f00', 8: '#e6186c', 9: '#a4946a' };

  const state = {
    tab: 'spots',
    sim: null, // 바꿔 본 시각(분). null 이면 실제 현재 시각
    config: null,
    data: {}, // spots, areas, events, trains
    error: {},
    line: '02호선',
    stationFilter: '',
    home: readHome(),
    sel: null,
    view: 'night', // night: 입체 지도, map: 카카오맵(없으면 OpenStreetMap)
    lines: {}, // 호선 번호 → 첫차·막차 표 (가려는 곳의 가까운 역에 쓴다)
    arrivals: {}, // '호선|역' → { at, rows } 실시간 도착
    rec: { choice: null, wish: '', loading: false, sent: 0, result: null, error: null },
  };

  function readHome() {
    try {
      return JSON.parse(localStorage.getItem('stillseoul.home') || 'null');
    } catch {
      return null;
    }
  }

  // ---------- 시각 ----------
  // 이 기기의 시간대와 상관없이 항상 한국 시각으로 계산한다.
  function now() {
    const d = new Date(Date.now() + 9 * 3600 * 1000);
    const realMin = d.getUTCHours() * 60 + d.getUTCMinutes();
    const min = state.sim ?? realMin;
    const dow = d.getUTCDay();
    // 새벽 5시 전은 "전날 밤"으로 본다 (예: 00:30 → 24:30)
    const late = min < 300;
    return {
      min,
      date: d.toISOString().slice(0, 10),
      dow,
      nightMin: late ? min + 1440 : min,
      nightDow: late ? (dow + 6) % 7 : dow,
      simulated: state.sim !== null,
    };
  }
  // 막차 시간표의 요일 구분(1 평일, 2 토요일, 3 휴일). 새벽은 전날 밤 기준이고, 바꿔 본 시각도 따른다.
  const dayType = () => {
    const d = now().nightDow;
    return d === 0 ? '3' : d === 6 ? '2' : '1';
  };
  const hhmm = (m) => {
    const x = ((m % 1440) + 1440) % 1440;
    return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0');
  };
  function span(m) {
    if (m < 60) return m + '분';
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `${h}시간 ${r}분` : `${h}시간`;
  }
  function sunsetMin() {
    const s = state.data.areas && state.data.areas.sunset;
    const m = s && s.match(/^(\d{1,2}):(\d{2})$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : 18 * 60;
  }

  // 운영시간(서버가 읽어 낸 값)과 지금 시각으로 상태를 정한다
  function status(h, n) {
    if (!h || !h.known) return { kind: 'unknown' };
    if (h.closedDows.includes(n.nightDow)) return { kind: 'closed', dayOff: true };
    if (h.weekendVaries && (n.nightDow === 0 || n.nightDow === 6)) return { kind: 'unknown' };
    if (h.always) return { kind: 'open', left: Infinity };
    const open = h.fromSunset || h.open === null ? sunsetMin() : h.open;
    let close = h.close;
    if (close <= open) close += 1440;
    const t = n.nightMin;
    if (t >= open && t < close) return { kind: 'open', left: close - t, close };
    if (t < open) return { kind: 'later', open };
    return { kind: 'closed', close };
  }

  // ---------- 자료 받기 ----------
  async function get(path) {
    const res = await fetch(path);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || '자료를 받지 못했습니다');
    return body;
  }
  async function load(key, path) {
    try {
      state.data[key] = await get(path);
      delete state.error[key];
    } catch (e) {
      state.error[key] = e.message;
    }
    render();
  }

  // ---------- 지도 ----------
  let mapView = null; // 평면 지도. 처음 고를 때 만든다
  let nightView = null; // 입체 지도
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const LEGEND_TIME = [
    ['open', '노란 기둥: 열려 있음. 높을수록 닫을 때까지 오래 남음'],
    ['soon', '빨간 기둥: 한 시간 안에 끝남'],
    ['off', '고리: 끝났거나 아직 시작 전'],
  ];
  const LEGEND_YOUTH = [['open', '기둥이 높을수록 지금 20·30대 비율이 높은 동네']];
  // 입체 지도에 세울 기둥: 높이(0~1, 6시간 남으면 가장 높다)와 이름표에 붙는 말
  function beam(st) {
    if (st.kind === 'open') return st.left === Infinity ? { h: 1, endless: true, sub: '24시간' } : { h: clamp(st.left / 360, 0.04, 1), sub: span(st.left) + ' 남음' };
    if (st.kind === 'later') return { h: 0, sub: hhmm(st.open) + ' 시작' };
    if (st.kind === 'closed') return { h: 0, sub: st.dayOff ? '쉬는 날' : '끝남' };
    return { h: 0, sub: '시간 확인' };
  }
  // 점 모양: 열린 곳은 안내판 색(검정 점, 노랑 테), 곧 끝나는 곳은 빨강, 나머지는 빈 점
  const DOT = {
    open: { radius: 8, color: '#ffd400', weight: 3, fillColor: '#000000', fillOpacity: 1 },
    soon: { radius: 8, color: '#ffffff', weight: 3, fillColor: '#d4281c', fillOpacity: 1 },
    off: { radius: 6, color: '#6b6b6b', weight: 2, fillColor: '#ffffff', fillOpacity: 1 },
  };

  function leafletView(el) {
    const map = L.map(el, { zoomControl: false }).setView([37.5665, 126.978], 12);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> 기여자',
    }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    const byId = new Map();
    // 지도 칸 크기가 바뀌면(화면 회전, 창 크기 조절) 타일을 다시 맞춘다
    if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe(el);
    return {
      set(points) {
        map.invalidateSize();
        layer.clearLayers();
        byId.clear();
        const ll = [];
        // 열린 곳이 위에 그려지도록 닫힌 곳부터 그린다
        for (const p of [...points].sort((a, b) => (a.tone === 'off' ? 0 : 1) - (b.tone === 'off' ? 0 : 1))) {
          const m = L.circleMarker([p.lat, p.lng], DOT[p.tone]).bindPopup(p.html);
          m.addTo(layer);
          byId.set(p.id, m);
          ll.push([p.lat, p.lng]);
        }
        if (ll.length) map.fitBounds(ll, { padding: [40, 40], maxZoom: 15 });
      },
      focus(id) {
        const m = byId.get(id);
        if (!m) return;
        map.setView(m.getLatLng(), Math.max(map.getZoom(), 15));
        m.openPopup();
      },
      relayout() {
        map.invalidateSize();
      },
    };
  }

  function kakaoView(el) {
    const K = window.kakao.maps;
    const map = new K.Map(el, { center: new K.LatLng(37.5665, 126.978), level: 8 });
    const info = new K.InfoWindow({ removable: true });
    const box = (html) => '<div style="padding:8px 10px;font-size:13.5px;line-height:1.45;color:#000;min-width:190px">' + html + '</div>';
    let markers = [];
    const byId = new Map();
    return {
      set(points) {
        markers.forEach((m) => m.setMap(null));
        markers = [];
        byId.clear();
        info.close();
        if (!points.length) return;
        const bounds = new K.LatLngBounds();
        for (const p of points) {
          const pos = new K.LatLng(p.lat, p.lng);
          const m = new K.Marker({ position: pos, title: p.title, opacity: p.tone === 'off' ? 0.5 : 1 });
          m.setMap(map);
          K.event.addListener(m, 'click', () => {
            info.setContent(box(p.html));
            info.open(map, m);
          });
          markers.push(m);
          byId.set(p.id, { m, pos, p });
          bounds.extend(pos);
        }
        map.setBounds(bounds);
      },
      focus(id) {
        const x = byId.get(id);
        if (!x) return;
        map.setLevel(4);
        map.panTo(x.pos);
        info.setContent(box(x.p.html));
        info.open(map, x.m);
      },
      relayout() {
        map.relayout();
      },
    };
  }

  function loadKakao(key) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('응답 없음')), 7000);
      const s = document.createElement('script');
      s.src = 'https://dapi.kakao.com/v2/maps/sdk.js?autoload=false&appkey=' + encodeURIComponent(key);
      s.onload = () => {
        try {
          window.kakao.maps.load(() => {
            clearTimeout(timer);
            resolve();
          });
        } catch (e) {
          clearTimeout(timer);
          reject(e);
        }
      };
      s.onerror = () => {
        clearTimeout(timer);
        reject(new Error('스크립트를 받지 못함'));
      };
      document.head.appendChild(s);
    });
  }

  const NOTE_NIGHT = '기둥이나 이름표를 누르면 운영시간과 카카오맵 길찾기가 나옵니다. 끌면 돌아가고, 휠을 굴리면 가까워집니다.';
  let noteFlat = '';
  // 평면 지도: 카카오맵 키가 있으면 카카오맵, 없거나 실패하면 OpenStreetMap
  async function initFlat() {
    const el = $('#map');
    const key = state.config && state.config.kakaoJsKey;
    if (key) {
      try {
        await loadKakao(key);
        mapView = kakaoView(el);
        noteFlat = '점을 누르면 운영시간과 카카오맵 길찾기가 나옵니다.';
        return;
      } catch (e) {
        noteFlat = '카카오맵을 불러오지 못해 OpenStreetMap으로 보여 줍니다. 카카오 개발자 사이트에 이 주소가 등록돼 있는지 확인하세요.';
      }
    } else {
      noteFlat = '점을 누르면 운영시간과 카카오맵 길찾기가 나옵니다. 지금 지도는 OpenStreetMap이고, 카카오맵 키를 넣으면 카카오맵으로 바뀝니다.';
    }
    mapView = leafletView(el);
  }

  let flatStarted = null;
  async function setView(view) {
    state.view = view;
    document.querySelectorAll('.viewsw button').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
    $('#night').hidden = view !== 'night';
    $('#map').hidden = view !== 'map';
    if (view === 'map') {
      if (!flatStarted) flatStarted = initFlat();
      await flatStarted;
      mapView.relayout();
      lastPointsKey = '';
    } else if (nightView) {
      nightView.relayout();
    }
    $('#mapNote').textContent = view === 'night' ? NOTE_NIGHT : noteFlat;
    render();
    if (state.sel) focusSelected();
  }

  async function initMap() {
    if (state.config && state.config.kakaoJsKey) $('#flatBtn').textContent = '카카오맵';
    try {
      const mod = await import('./night3d.js');
      nightView = await mod.createNightView($('#night'), { onPick: pickFromMap });
      $('#mapNote').textContent = NOTE_NIGHT;
    } catch (e) {
      // 입체 지도를 그리지 못하는 기기에서는 평면 지도만 쓴다
      console.warn('입체 지도를 열지 못했습니다:', e);
      document.querySelector('.viewsw').hidden = true;
      await setView('map');
    }
  }

  // 지도에서 고른 곳을 목록에서도 표시한다
  function pickFromMap(id) {
    state.sel = id;
    document.querySelectorAll('.row.sel').forEach((x) => x.classList.remove('sel'));
    if (!id) return;
    const row = [...document.querySelectorAll('.row[data-id]')].find((r) => r.dataset.id === id);
    if (!row) return;
    row.classList.add('sel');
    render();
    // 목록이 따로 스크롤되는 넓은 화면에서만 그 줄로 옮긴다 (휴대폰에서는 지도가 화면 밖으로 밀리지 않게)
    const fresh = [...document.querySelectorAll('.row[data-id]')].find((r) => r.dataset.id === id);
    if (fresh && getComputedStyle($('#list')).overflowY !== 'visible') fresh.scrollIntoView({ block: 'nearest' });
  }
  function focusSelected() {
    const v = state.view === 'night' ? nightView : mapView;
    if (v && state.sel) v.focus(state.sel);
  }

  const kakaoLink = (title, lat, lng) => `https://map.kakao.com/link/to/${encodeURIComponent(title)},${lat},${lng}`;
  function popup(title, lines, lat, lng) {
    return `<b>${esc(title)}</b><br>${lines.filter(Boolean).map(esc).join('<br>')}<br><a href="${kakaoLink(title, lat, lng)}" target="_blank" rel="noopener">카카오맵 길찾기</a>`;
  }

  // ---------- 가려는 곳의 가까운 역: 막차, 첫차, 지금 들어오는 열차 ----------
  // "지하철 4호선 혜화역 4번 출구" → { line: 4, name: '혜화' }
  function stationOf(text) {
    const m = String(text || '').match(/([1-9])호선[^역]*?([가-힣0-9·]+)(?:\([^)]*\))?역/);
    return m ? { line: Number(m[1]), name: m[2] } : null;
  }
  const baseName = (s) => String(s || '').replace(/\(.*?\)/g, '').replace(/역$/, '').trim();
  const lineLoading = new Set();
  const lineTried = {};
  function loadLine(no) {
    // 원본이 빈 결과를 줄 때가 있어, 못 받은 호선은 1분 뒤에 다시 묻는다
    if (state.lines[no] || lineLoading.has(no) || Date.now() - (lineTried[no] || 0) < 60000) return;
    lineTried[no] = Date.now();
    lineLoading.add(no);
    const day = dayType();
    get('/api/lasttrain?line=' + encodeURIComponent(String(no).padStart(2, '0') + '호선') + '&day=' + day)
      .then((d) => {
        if (!d.rows.length || day !== dayType()) return; // 받는 사이에 요일 구분이 바뀌었으면 버린다
        state.lines[no] = d;
        render();
      })
      .catch(() => {})
      .finally(() => lineLoading.delete(no));
  }
  // 막차 표는 요일 구분(평일·토요일·휴일)마다 다르다. 시각을 바꿔 보거나 새벽 5시를 지나
  // 구분이 바뀌면 받아 둔 표를 버리고 새 구분으로 다시 받는다.
  let linesDay = null;
  function syncDay() {
    const d = dayType();
    if (linesDay === null) linesDay = d;
    if (d === linesDay) return;
    linesDay = d;
    state.lines = {};
    for (const k of Object.keys(lineTried)) delete lineTried[k];
    if (state.data.trains) {
      delete state.data.trains;
      if (state.tab === 'trains') load('trains', '/api/lasttrain?line=' + encodeURIComponent(state.line) + '&day=' + d);
    }
  }
  // 그 역의 방향별 막차와 가장 이른 첫차. 표를 아직 못 받았으면 null.
  function trainsAt(st, n) {
    if (!st) return null;
    const d = state.lines[st.line];
    if (!d) {
      loadLine(st.line);
      return null;
    }
    const rows = d.rows.filter((r) => baseName(r.station) === st.name && r.last !== null);
    if (!rows.length) return null;
    // 갈림길 역(신도림·성수 등)은 같은 방향·같은 시각 줄이 두 번 들어 있어 하나만 남긴다
    const seen = new Set();
    const lasts = rows
      .map((r) => ({ to: r.to, last: r.last, left: r.last - n.nightMin }))
      .filter((x) => !seen.has(x.to + '|' + x.last) && seen.add(x.to + '|' + x.last))
      .sort((a, b) => b.last - a.last);
    const firsts = rows.filter((r) => r.first !== null).sort((a, b) => a.first - b.first);
    return { lasts, first: firsts[0] || null, full: rows[0].station };
  }
  function trainsHtml(st, n) {
    const t = trainsAt(st, n);
    if (!t) return null;
    const alive = t.lasts.filter((x) => x.left > 0);
    const lastText = alive.length ? alive.map((x) => `${esc(x.to)}행 ${hhmm(x.last)} <b>${span(x.left)} 남음</b>`).join(', ') : '<b>오늘 막차는 끊겼습니다</b>';
    const firstText = t.first ? ` 첫차 ${hhmm(t.first.first)}` : '';
    return `<span class="raw train${alive.some((x) => x.left <= 60) || !alive.length ? ' soon' : ''}">${lineBadge(st.line)}${esc(st.name)}역 막차 ${lastText}.${firstText}</span>`;
  }
  // 고른 곳의 역에 지금 들어오는 열차. 20초가 지나면 다시 받는다.
  const arrLoading = new Set();
  function arrivalsHtml(st) {
    if (!st || !(state.config && state.config.metro)) return null;
    const t = trainsAt(st, now());
    const name = t ? t.full : st.name; // 첫차·막차 표에 적힌 역 이름이 실시간 자료의 이름과 같다
    const key = st.line + '|' + name;
    const hit = state.arrivals[key];
    if ((!hit || Date.now() - hit.at > 20000) && !arrLoading.has(key)) {
      arrLoading.add(key);
      get(`/api/arrivals?line=${st.line}&station=${encodeURIComponent(name)}`)
        .then((d) => {
          state.arrivals[key] = { at: Date.now(), rows: d.rows };
        })
        .catch(() => {
          state.arrivals[key] = { at: Date.now(), rows: null };
        })
        .finally(() => {
          arrLoading.delete(key);
          render();
        });
    }
    if (!hit) return '<span class="raw live">지금 들어오는 열차를 확인하고 있습니다.</span>';
    if (!hit.rows) return '<span class="raw live">실시간 열차 정보를 받지 못했습니다.</span>';
    if (!hit.rows.length) return '<span class="raw live">지금 들어오는 열차가 없습니다.</span>';
    // 방향마다 가장 먼저 오는 열차 하나씩
    const seen = new Set();
    const bits = [];
    for (const r of hit.rows.slice().sort((a, b) => (a.secs ?? 9e9) - (b.secs ?? 9e9))) {
      if (seen.has(r.dir)) continue;
      seen.add(r.dir);
      const when = r.secs > 0 ? `${Math.floor(r.secs / 60) ? Math.floor(r.secs / 60) + '분 ' : ''}${r.secs % 60 ? (r.secs % 60) + '초 ' : ''}뒤` : r.msg;
      bits.push(`${esc(r.to)}행 <b>${esc(when)}</b>${r.secs > 0 && r.at ? ` (지금 ${esc(r.at)})` : ''}${r.lastCar ? ' <b>막차</b>' : ''}`);
    }
    return `<span class="raw live">지금 들어오는 열차: ${bits.join(', ')}</span>`;
  }

  // ---------- 화면 조각 ----------
  const lineBadge = (n) => `<span class="ln" style="background:${LINE_COLOR[n] || '#5f6368'}" aria-label="${n}호선">${n}</span>`;
  // "지하철 4호선 혜화역 4번 출구" → 노선 색 숫자 + "혜화역 4번 출구"
  const withLines = (text) => esc(text).replace(/(?:지하철\s*)?([1-9])호선\s*/g, (_, n) => lineBadge(n));
  const metaHtml = (bits) => bits.filter(Boolean).map((b) => `<span class="m">${b}</span>`).join('');

  // 줄 왼쪽의 시간 칸
  function timeCell(st) {
    if (st.kind === 'open') {
      if (st.left === Infinity) return { big: '24시간', small: '열려 있음' };
      return { big: span(st.left), small: '남음', long: st.left >= 60 };
    }
    if (st.kind === 'later') return { big: hhmm(st.open), small: '시작' };
    if (st.kind === 'closed') return st.dayOff ? { big: '쉬는 날', small: '', long: true } : { big: hhmm(st.close), small: '끝남' };
    return { big: '', small: '시간 확인' };
  }
  function rowHtml({ id, cls = '', cell, title, meta, bar = null }) {
    const sel = id && state.sel === id ? ' sel' : '';
    // bar: 남은 시간 막대의 길이(0~1). 입체 지도의 기둥 높이와 같은 값이다.
    const idAttr = (id ? ` data-id="${esc(id)}"` : '') + (bar !== null ? ` style="--h:${bar.toFixed(3)}"` : '');
    if (bar !== null) cls += ' bar';
    const big = cell.big ? `<span class="big${cell.long ? ' long' : ''}">${esc(cell.big)}</span>` : '';
    const small = cell.small ? `<span class="small">${esc(cell.small)}</span>` : '';
    return `<div class="row ${cls}${sel}"${idAttr}><div class="t">${big}${small}</div><div><div class="title">${title}</div><div class="meta">${meta}</div></div></div>`;
  }
  const rowClass = (st) => (st.kind === 'closed' || st.kind === 'unknown' ? 'off' : st.kind === 'open' && st.left <= 60 ? 'soon' : '');
  const tone = (st) => (st.kind !== 'open' ? 'off' : st.left <= 60 ? 'soon' : 'open');

  const ORDER = { open: 0, later: 1, unknown: 2, closed: 3 };
  function sortByStatus(items) {
    return items.sort((a, b) => {
      const d = ORDER[a.st.kind] - ORDER[b.st.kind];
      if (d) return d;
      if (a.st.kind === 'open') return a.st.left - b.st.left;
      if (a.st.kind === 'later') return a.st.open - b.st.open;
      return a.title.localeCompare(b.title, 'ko');
    });
  }
  const GROUP = { open: '지금 열려 있음', later: '아직 시작 전', unknown: '운영시간을 읽지 못해 원문을 보여 드립니다', closed: '오늘은 끝남' };
  const GROUP_EVENT = { open: '지금 진행 중', later: '아직 시작 전', unknown: '시간을 읽지 못해 원문을 보여 드립니다', closed: '오늘은 끝남' };

  function groupedHtml(items, labels, unit, toRow) {
    let html = '';
    let last = null;
    for (const it of items) {
      if (it.st.kind !== last) {
        const n = items.filter((x) => x.st.kind === it.st.kind).length;
        html += `<div class="group">${labels[it.st.kind]}<span>${n}${unit}</span></div>`;
        last = it.st.kind;
      }
      html += toRow(it);
    }
    return html;
  }

  function waiting(key) {
    if (state.error[key]) return `<p class="msg err">자료를 받지 못했습니다. ${esc(state.error[key])}</p>`;
    if (!state.data[key]) return '<p class="msg">서울 열린데이터광장에서 받아 오고 있습니다.</p>';
    return null;
  }

  // 탭과 추천이 함께 쓰는 목록. id는 받아 온 순서로 붙여 정렬해도 바뀌지 않는다.
  const spotItems = (n) => (state.data.spots ? state.data.spots.rows.map((r, i) => ({ ...r, id: 's' + i, st: status(r.hours, n) })) : []);
  const eventItems = (n) => (state.data.events ? state.data.events.rows.map((r, i) => ({ ...r, id: 'e' + i, st: status(r.hours, n) })) : []);
  const areaItems = () =>
    state.data.areas ? state.data.areas.rows.map((r, i) => ({ ...r, id: 'a' + i, youth: r.ok ? Math.round(((r.rate20 || 0) + (r.rate30 || 0)) * 10) / 10 : -1 })) : [];

  // ---------- 탭별 화면: { html, points, lead } ----------
  function renderSpots(n) {
    const wait = waiting('spots');
    if (wait) return { html: wait, points: [], lead: '' };
    const d = state.data.spots;
    const items = sortByStatus(spotItems(n));
    const open = items.filter((it) => it.st.kind === 'open');
    const soonest = open.find((it) => it.st.left !== Infinity);
    let lead = open.length ? `야경명소 ${items.length}곳 가운데 <b>${open.length}곳</b>이 지금 열려 있습니다.` : '지금 열려 있는 야경명소가 없습니다. 아래에서 다시 여는 시각을 확인하세요.';
    if (soonest) lead += ` 가장 먼저 끝나는 곳은 ${esc(soonest.title)}, <b>${span(soonest.st.left)}</b> 남았습니다.`;

    const html = groupedHtml(items, GROUP, '곳', (it) => {
      const showRaw = it.st.kind === 'unknown' || it.st.kind === 'closed';
      const bits = [
        it.st.kind === 'open' && it.st.left !== Infinity ? esc(hhmm(it.st.close) + '까지') : null,
        esc(it.free),
        !showRaw && it.subway ? withLines(it.subway) : null,
        showRaw ? `<span class="raw">${esc(it.hours.raw)}</span>` : null,
        it.st.kind !== 'closed' ? trainsHtml(stationOf(it.subway), n) : null,
        state.sel === it.id ? arrivalsHtml(stationOf(it.subway)) : null,
      ];
      return rowHtml({ id: it.id, cls: rowClass(it.st), cell: timeCell(it.st), title: esc(it.title), meta: metaHtml(bits), bar: it.st.kind === 'open' ? beam(it.st).h : null });
    });
    const points = items
      .filter((it) => it.lat && it.lng)
      .map((it) => ({ id: it.id, lat: it.lat, lng: it.lng, title: it.title, tone: tone(it.st), ...beam(it.st), html: popup(it.title, [it.hours.raw, it.addr], it.lat, it.lng) }));
    return { html, points, lead };
  }

  function renderEvents(n) {
    const wait = waiting('events');
    if (wait) return { html: wait, points: [], lead: '' };
    const d = state.data.events;
    if (!d.rows.length) return { html: '<p class="msg">오늘 날짜로 등록된 행사가 없습니다.</p>', points: [], lead: '오늘 날짜로 등록된 문화행사가 없습니다.' };
    const items = sortByStatus(eventItems(n));
    const open = items.filter((it) => it.st.kind === 'open').length;
    const lead = open ? `오늘 문화행사 ${items.length}건 가운데 <b>${open}건</b>이 지금 진행 중입니다.` : `오늘 문화행사 ${items.length}건 가운데 지금 진행 중인 것은 없습니다.`;
    const html = groupedHtml(items, GROUP_EVENT, '건', (it) => {
      const bits = [
        esc(it.place),
        esc(it.gu),
        esc(it.free),
        it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener">행사 안내 보기</a>` : null,
        it.hours.raw ? `<span class="raw">${esc(it.hours.raw)}</span>` : null,
      ];
      return rowHtml({ id: it.id, cls: rowClass(it.st), cell: timeCell(it.st), title: esc(it.title), meta: metaHtml(bits), bar: it.st.kind === 'open' ? beam(it.st).h : null });
    });
    const points = items
      .filter((it) => it.lat && it.lng)
      .map((it) => ({ id: it.id, lat: it.lat, lng: it.lng, title: it.title, tone: tone(it.st), ...beam(it.st), html: popup(it.title, [it.place, it.hours.raw], it.lat, it.lng) }));
    return { html, points, lead };
  }

  const man = (v) => (v === null ? '?' : v >= 10000 ? (v / 10000).toFixed(1).replace(/\.0$/, '') + '만' : v.toLocaleString('ko-KR'));

  function renderAreas() {
    const wait = waiting('areas');
    if (wait) return { html: wait, points: [], lead: '' };
    const rows = areaItems();
    rows.sort((a, b) => b.youth - a.youth);
    const ok = rows.filter((r) => r.ok);
    const lead = ok.length ? `지금 20·30대 비율이 가장 높은 곳은 ${esc(ok[0].name)}, <b>${ok[0].youth}%</b>입니다.` : '실시간 인구 자료를 받지 못했습니다.';
    let html = `<div class="group">20·30대 비율이 높은 순<span>${ok.length}곳 조회</span></div>`;
    for (const r of rows) {
      if (!r.ok) {
        html += rowHtml({ cls: 'plain off', cell: { big: '', small: '조회 안 됨' }, title: esc(r.name), meta: metaHtml([esc(r.reason)]) });
        continue;
      }
      const f22 = r.forecast.find((f) => /22:00$/.test(f.time));
      const bits = [
        esc(`지금 ${man(r.popMin)}~${man(r.popMax)}명, 혼잡도 ${r.congest}`),
        f22 ? `<span class="raw">${esc(`밤 10시 예측 ${man(f22.min)}~${man(f22.max)}명, ${f22.level}`)}</span>` : null,
        r.foodMerchants ? `<span class="raw">${esc(`음식·음료 가맹점 ${r.foodMerchants.toLocaleString('ko-KR')}곳`)}</span>` : null,
        `<span class="raw">${esc(`20대 ${r.rate20}%, 30대 ${r.rate30}% (${r.time.slice(11)} 집계)`)}</span>`,
      ];
      html += rowHtml({ id: r.id, cell: { big: r.youth + '%', small: '20·30대' }, title: esc(r.name), meta: metaHtml(bits) });
    }
    const points = ok
      .filter((r) => r.lat && r.lng)
      .map((r) => ({
        id: r.id,
        lat: r.lat,
        lng: r.lng,
        title: r.name,
        tone: 'open',
        h: clamp(r.youth / 60, 0.05, 1),
        sub: `20·30대 ${r.youth}%`,
        html: popup(r.name, [`20·30대 ${r.youth}%, 혼잡도 ${r.congest}`, r.stations.slice(0, 3).join(', ')], r.lat, r.lng),
      }));
    return { html, points, lead, legend: LEGEND_YOUTH };
  }

  function renderTrains(n) {
    const lineNo = Number(state.line.slice(0, 2));
    const options = (state.config ? state.config.lines : [state.line]).map((l) => `<option value="${l}"${l === state.line ? ' selected' : ''}>${Number(l.slice(0, 2))}호선</option>`).join('');
    let html = `<div class="tools"><select id="line" aria-label="호선">${options}</select><input id="stationFilter" type="search" placeholder="역 이름으로 찾기" value="${esc(state.stationFilter)}" aria-label="역 이름"></div>`;
    const lead = state.home ? '다른 역으로 바꾸려면 아래에서 다시 고르세요.' : '집에 가는 역을 골라 내 막차로 지정하면, 남은 시간을 위에 계속 보여 드립니다.';
    const wait = waiting('trains');
    if (wait) return { html: html + wait, points: null, lead };
    const d = state.data.trains;
    const dayName = { 1: '평일', 2: '토요일', 3: '휴일' }[d.dayType];
    const rows = d.rows
      .filter((r) => r.last !== null && (!state.stationFilter || r.station.includes(state.stationFilter)))
      .sort((a, b) => a.station.localeCompare(b.station, 'ko') || a.dir.localeCompare(b.dir));
    html += `<div class="group">${lineNo}호선 ${dayName} 막차<span>${rows.length}건</span></div>`;
    for (const r of rows) {
      const left = r.last - n.nightMin;
      const home = esc(JSON.stringify({ station: r.station, to: r.to, last: r.last, line: d.line }));
      html += rowHtml({
        cls: 'plain' + (left > 0 ? (left <= 60 ? ' soon' : '') : ' off'),
        cell: { big: hhmm(r.last), small: left > 0 ? span(left) + ' 남음' : '끊김' },
        title: lineBadge(lineNo) + esc(r.station) + '역',
        meta: `${esc(r.to)}행<br><button type="button" class="setbtn" data-home='${home}'>내 막차로 지정</button>`,
      });
    }
    if (!rows.length) html += '<p class="msg">그 이름의 역이 없습니다. 호선을 바꿔 보세요.</p>';
    return { html, points: null, lead };
  }

  // ---------- 추천 (Claude API) ----------
  const STATUS_WORD = { open: '열려 있음', later: '아직 시작 전', unknown: '시간 모름' };
  const MAX_SEND = 80; // 서버가 받는 후보 수
  const clip = (s, len) => (s && s.length > len ? s.slice(0, len - 1) + '…' : s);

  // Claude에게 보낼 후보: 끝난 곳은 빼고, 지금 상태와 남은 시간을 붙인다
  function candidates(n) {
    const timed = (it, kind, extra) => {
      const c = { id: it.id, kind, title: it.title, status: STATUS_WORD[it.st.kind], free: it.free, hours_text: clip(it.hours.raw, 300), ...extra };
      if (it.st.kind === 'open') {
        if (it.st.left === Infinity) c.status = '24시간 열려 있음';
        else {
          c.minutes_left = it.st.left;
          c.closes_at = hhmm(it.st.close);
        }
      }
      if (it.st.kind === 'later') c.opens_at = hhmm(it.st.open);
      return c;
    };
    const alive = (items) => sortByStatus(items.filter((it) => it.st.kind !== 'closed'));
    // 가까운 역의 방향별 막차. 방향마다 막차가 달라서 남은 방향을 이른 순으로 모두 보낸다.
    const lastAt = (it) => {
      const st = stationOf(it.subway);
      const t = trainsAt(st, n);
      if (!t) return undefined;
      const left = t.lasts.filter((x) => x.left > 0).sort((a, b) => a.last - b.last);
      if (!left.length) return `${st.name}역 오늘 막차 끊김`;
      return `${st.name}역 막차 ` + left.map((x) => `${x.to}행 ${hhmm(x.last)}(${x.left}분 남음)`).join(', ');
    };
    const spots = alive(spotItems(n)).map((it) => timed(it, '야경명소', { near: clip(it.subway, 200), place: it.addr, last_train_here: lastAt(it) }));
    const areas = areaItems()
      .filter((r) => r.ok)
      .map((r) => {
        const f22 = r.forecast.find((f) => /22:00$/.test(f.time));
        return {
          id: r.id,
          kind: '동네',
          title: r.name,
          status: '실시간 인구 자료 있음',
          youth_pct: r.youth,
          congestion: r.congest,
          people_now: `${man(r.popMin)}~${man(r.popMax)}명`,
          forecast_22: f22 ? `${man(f22.min)}~${man(f22.max)}명, ${f22.level}` : undefined,
          near: r.stations.slice(0, 3).join(', '),
        };
      });
    const events = alive(eventItems(n)).map((it) => timed(it, '문화행사', { place: [it.place, it.gu].filter(Boolean).join(', ') }));
    // 행사가 많은 날은 진행 중·곧 시작하는 순으로 자리가 남는 만큼만 보낸다
    return [...spots, ...areas, ...events].slice(0, MAX_SEND);
  }

  // 추천 전에 명소 근처 역의 막차 표를 받아 둔다. 최대 4초 기다리고, 못 받은 곳은 막차 정보 없이 보낸다.
  function linesReady(n, ms = 4000) {
    const open = spotItems(n).filter((it) => it.st.kind !== 'closed');
    const need = [...new Set(open.map((it) => stationOf(it.subway)).filter(Boolean).map((st) => st.line))].filter((no) => !state.lines[no]);
    need.forEach((no) => loadLine(no));
    const t0 = Date.now();
    return new Promise((resolve) => {
      (function wait() {
        if (need.every((no) => state.lines[no] || !lineLoading.has(no)) || Date.now() - t0 > ms) resolve();
        else setTimeout(wait, 150);
      })();
    });
  }

  async function ask() {
    const rec = state.rec;
    if (rec.loading) return;
    rec.loading = true;
    rec.error = null;
    rec.sent = candidates(now()).length;
    render();
    await linesReady(now());
    const n = now();
    const list = candidates(n);
    const left = state.home ? state.home.last - n.nightMin : 0;
    rec.sent = list.length;
    try {
      const res = await fetch('/api/recommend', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          choice: rec.choice,
          wish: rec.wish,
          clock: hhmm(n.min),
          dow: DOW[n.dow],
          simulated: n.simulated,
          home: left > 0 ? { station: state.home.station, to: state.home.to, last: hhmm(state.home.last), minutes_left: left } : null,
          candidates: list,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || '추천을 받지 못했습니다');
      rec.result = { ...body, clock: hhmm(n.min) };
    } catch (e) {
      rec.error = e.message;
      rec.result = null;
    }
    rec.loading = false;
    render();
  }

  function renderRecommend(n) {
    const rec = state.rec;
    const ai = state.config && state.config.ai;
    const ready = Boolean(ai && ai.ready);
    const loaded = ['spots', 'events', 'areas'].every((k) => state.data[k] || state.error[k]);
    const options = (ai ? ai.choices : []).map((c) => `<option value="${esc(c.id)}"${c.id === rec.choice ? ' selected' : ''}>${esc(c.label)}</option>`).join('');
    let html =
      '<div class="ask"><label for="wish">어떤 밤을 보내고 싶으세요?</label>' +
      `<input id="wish" type="text" maxlength="200" value="${esc(rec.wish)}" placeholder="예: 조용히 걷고 싶어요. 비워 두셔도 됩니다." autocomplete="off">` +
      `<div class="askrow"><select id="choice" aria-label="모델과 추론 강도">${options}</select>` +
      `<button type="button" id="askBtn" class="go"${!ready || !loaded || rec.loading ? ' disabled' : ''}>${rec.loading ? '고르는 중' : '추천 받기'}</button></div>` +
      '<p class="hint">high 쪽이 더 꼼꼼하게 고르지만 더 느리고 비용이 더 듭니다.</p></div>';
    let lead = '지금 열려 있는 곳과 막차 시각을 보고 Claude가 오늘 밤 동선을 골라 드립니다.';
    const points = [];

    if (!ready) {
      lead = 'Claude API 키를 넣으면 오늘 밤 동선을 추천받을 수 있습니다.';
      html += '<p class="msg">.env 파일에 Claude API 키(ANTHROPIC_API_KEY)를 넣고 서버를 다시 켜면 추천 받기 버튼이 켜집니다.</p>';
    } else if (rec.loading) {
      html += `<p class="msg">Claude가 후보 ${rec.sent}곳을 살펴보고 있습니다. high는 30초 넘게 걸릴 수 있습니다.</p>`;
    } else if (rec.error) {
      html += `<p class="msg err">${esc(rec.error)}</p>`;
    } else if (rec.result) {
      const r = rec.result;
      if (r.summary) lead = esc(r.summary);
      const byId = new Map([...spotItems(n), ...eventItems(n), ...areaItems()].map((it) => [it.id, it]));
      const picks = r.picks.map((p) => ({ ...p, it: byId.get(p.id) })).filter((p) => p.it);
      if (!picks.length) {
        html += '<p class="msg">지금 조건으로는 고를 만한 곳이 없었습니다. 시각이나 바람을 바꿔 다시 받아 보세요.</p>';
      } else {
        html += `<div class="group">추천 순서<span>${picks.length}곳, ${esc(r.clock)} 기준</span></div>`;
        for (const p of picks) {
          const it = p.it;
          const isArea = it.id[0] === 'a';
          const title = isArea ? it.name : it.title;
          const meta = metaHtml([esc(p.reason), p.stay_minutes ? `<span class="raw">${esc(`머무는 시간 약 ${span(p.stay_minutes)}`)}</span>` : null]);
          html += rowHtml({
            id: it.id,
            cls: isArea ? '' : rowClass(it.st),
            cell: isArea ? { big: it.youth + '%', small: '20·30대' } : timeCell(it.st),
            title: esc(title),
            meta,
          });
          if (it.lat && it.lng) {
            const line = isArea ? `20·30대 ${it.youth}%, 혼잡도 ${it.congest}` : it.hours.raw;
            const b = isArea ? { h: clamp(it.youth / 60, 0.05, 1), sub: `20·30대 ${it.youth}%` } : beam(it.st);
            points.push({ id: it.id, lat: it.lat, lng: it.lng, title, tone: isArea ? 'open' : tone(it.st), ...b, sub: `${points.length + 1}번째, ${b.sub}`, html: popup(title, [line, p.reason], it.lat, it.lng) });
          }
        }
      }
      if (r.note) html += `<p class="msg">${esc(r.note)}</p>`;
      const asked = r.choice.startsWith('opus') ? 'claude-opus-5-5' : 'claude-sonnet-5-5';
      const served = r.servedBy && !r.servedBy.startsWith(asked) ? `, 대체 모델 ${r.servedBy}이 답함` : '';
      html += `<p class="msg by">${esc(r.label + served)}, ${r.seconds}초 걸림</p>`;
    }
    return { html, points, lead };
  }

  function renderSign(n, lead) {
    $('#clock').textContent = hhmm(n.min);
    $('#clockNote').textContent = `${DOW[n.dow]}요일, ${n.simulated ? '바꿔 본 시각' : '지금'}`;
    $('#lead').innerHTML = lead;
    const h = $('#home');
    if (state.home) {
      const left = state.home.last - n.nightMin;
      const no = Number(String(state.home.line).slice(0, 2));
      h.hidden = false;
      h.innerHTML =
        `<span>내 막차</span>${lineBadge(no)}<span>${esc(state.home.station)}역 ${esc(state.home.to)}행 <b>${hhmm(state.home.last)}</b></span>` +
        (left > 0 ? `<span><b>${span(left)}</b> 남음</span>` : '<span>이미 끊겼습니다</span>') +
        '<button type="button" id="homeClear">지우기</button>';
    } else {
      h.hidden = true;
    }
  }

  let lastPointsKey = '';
  let lastNightKey = '';
  function render() {
    syncDay();
    const n = now();
    const out = { spots: renderSpots, areas: renderAreas, events: renderEvents, trains: renderTrains, rec: renderRecommend }[state.tab](n);
    renderSign(n, out.lead);
    // 입력 중인 칸(역 이름, 바람)의 커서를 지키며 목록을 갈아 끼운다
    const list = $('#list');
    const active = document.activeElement;
    const typing = active && ['stationFilter', 'wish'].includes(active.id) ? { id: active.id, at: active.selectionStart } : null;
    const scroll = list.scrollTop;
    list.innerHTML = out.html;
    list.scrollTop = scroll;
    if (typing) {
      const f = document.getElementById(typing.id);
      if (f) {
        f.focus();
        const at = typing.at ?? f.value.length;
        f.setSelectionRange(at, at);
      }
    }
    if (out.points) {
      // 평면 지도는 보일 때만, 상태가 바뀐 경우에만 다시 그린다 (볼 때마다 지도가 움직이지 않게)
      const key = state.tab + '|' + out.points.map((p) => p.id + p.tone).join(',');
      if (mapView && state.view === 'map' && key !== lastPointsKey) {
        mapView.set(out.points);
        lastPointsKey = key;
      }
      // 입체 지도는 남은 시간이 줄면 기둥도 낮아진다
      const nightKey = state.tab + '|' + out.points.map((p) => p.id + p.tone + Math.round((p.h || 0) * 60) + (p.sub || '')).join(',');
      if (nightView && nightKey !== lastNightKey) {
        nightView.set(out.points, { legend: out.legend || LEGEND_TIME });
        lastNightKey = nightKey;
      }
    }
  }

  // ---------- 조작 ----------
  function loadTab(tab) {
    if (tab === 'spots' && !state.data.spots) load('spots', '/api/spots');
    if (tab === 'events' && !state.data.events) load('events', '/api/events');
    if (tab === 'areas' && !state.data.areas) load('areas', '/api/areas');
    if (tab === 'trains' && !state.data.trains) load('trains', '/api/lasttrain?line=' + encodeURIComponent(state.line) + '&day=' + dayType());
    if (tab === 'rec') ['spots', 'events', 'areas'].forEach(loadTab); // 추천은 세 자료를 모두 본다
  }

  document.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    state.tab = b.dataset.tab;
    state.sel = null;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    $('#list').scrollTop = 0;
    loadTab(state.tab);
    render();
  });

  $('#list').addEventListener('click', (e) => {
    if (e.target.id === 'askBtn') {
      ask();
      return;
    }
    const set = e.target.closest('.setbtn');
    if (set) {
      state.home = JSON.parse(set.dataset.home);
      localStorage.setItem('stillseoul.home', JSON.stringify(state.home));
      render();
      return;
    }
    if (e.target.closest('a')) return;
    const row = e.target.closest('.row[data-id]');
    if (!row) return;
    state.sel = row.dataset.id;
    document.querySelectorAll('.row.sel').forEach((x) => x.classList.remove('sel'));
    row.classList.add('sel');
    focusSelected();
    render(); // 고른 곳의 역에 지금 들어오는 열차를 붙인다
  });
  document.querySelector('.viewsw').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (b && b.dataset.view !== state.view) setView(b.dataset.view);
  });
  $('#list').addEventListener('change', (e) => {
    if (e.target.id === 'choice') {
      state.rec.choice = e.target.value;
      return;
    }
    if (e.target.id === 'line') {
      state.line = e.target.value;
      delete state.data.trains;
      load('trains', '/api/lasttrain?line=' + encodeURIComponent(state.line) + '&day=' + dayType());
      render();
    }
  });
  $('#list').addEventListener('input', (e) => {
    if (e.target.id === 'stationFilter') {
      state.stationFilter = e.target.value.trim();
      render();
    }
    if (e.target.id === 'wish') state.rec.wish = e.target.value; // 다시 그리지 않고 값만 기억한다
  });
  $('#list').addEventListener('keydown', (e) => {
    if (e.target.id === 'wish' && e.key === 'Enter' && !e.isComposing) {
      const btn = $('#askBtn');
      if (btn && !btn.disabled) ask();
    }
  });
  $('#home').addEventListener('click', (e) => {
    if (e.target.id !== 'homeClear') return;
    state.home = null;
    localStorage.removeItem('stillseoul.home');
    render();
  });

  $('#sim').addEventListener('input', (e) => {
    const m = e.target.value.match(/^(\d{2}):(\d{2})$/);
    state.sim = m ? Number(m[1]) * 60 + Number(m[2]) : null;
    render();
  });
  $('#simNight').addEventListener('click', () => {
    state.sim = 22 * 60;
    $('#sim').value = '22:00';
    render();
  });
  $('#simReset').addEventListener('click', () => {
    state.sim = null;
    $('#sim').value = '';
    render();
  });

  // ---------- 시작 ----------
  (async function start() {
    render();
    try {
      state.config = await get('/api/config');
    } catch {
      state.config = { sample: true, kakaoJsKey: '', lines: ['02호선'] };
    }
    if (state.config.ai) state.rec.choice = state.config.ai.defaultChoice;
    // 주소 끝에 ?t=22:00 을 붙이면 그 시각의 모습으로 연다 (시연, 화면 갈무리용)
    const t = new URLSearchParams(location.search).get('t');
    const tm = t && t.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (tm) {
      state.sim = Number(tm[1]) * 60 + Number(tm[2]);
      $('#sim').value = t;
    }
    if (state.config.sample) {
      const el = $('#notice');
      el.hidden = false;
      el.textContent = '샘플 키로 연결돼 있어 항목마다 5건만 보이고, 동네는 광화문·덕수궁만 조회됩니다. .env 파일에 인증키를 넣으면 전체가 보입니다.';
    }
    await initMap();
    loadTab('spots');
    load('areas', '/api/areas'); // 일몰 시각(조명 점등 기준)에도 쓰인다
    render();
    setInterval(render, 30000);
  })();
})();
