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
  let mapView = null;
  // 점 모양: 열린 곳은 안내판 색(검정 점, 노랑 테), 곧 끝나는 곳은 빨강, 나머지는 빈 점
  const DOT = {
    open: { radius: 8, color: '#ffd400', weight: 3, fillColor: '#000000', fillOpacity: 1 },
    soon: { radius: 8, color: '#ffffff', weight: 3, fillColor: '#d4281c', fillOpacity: 1 },
    off: { radius: 6, color: '#6b6b6b', weight: 2, fillColor: '#ffffff', fillOpacity: 1 },
  };

  function leafletView(el) {
    const map = L.map(el, { zoomControl: true }).setView([37.5665, 126.978], 12);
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

  async function initMap() {
    const el = $('#map');
    const key = state.config && state.config.kakaoJsKey;
    if (key) {
      try {
        await loadKakao(key);
        mapView = kakaoView(el);
        $('#mapNote').textContent = '점을 누르면 운영시간과 카카오맵 길찾기가 나옵니다.';
        return;
      } catch (e) {
        $('#mapNote').textContent = '카카오맵을 불러오지 못해 OpenStreetMap으로 보여 줍니다. 카카오 개발자 사이트에 이 주소가 등록돼 있는지 확인하세요.';
      }
    } else {
      $('#mapNote').textContent = '점을 누르면 운영시간과 카카오맵 길찾기가 나옵니다. 지금 지도는 OpenStreetMap이고, 카카오맵 키를 넣으면 카카오맵으로 바뀝니다.';
    }
    mapView = leafletView(el);
  }

  const kakaoLink = (title, lat, lng) => `https://map.kakao.com/link/to/${encodeURIComponent(title)},${lat},${lng}`;
  function popup(title, lines, lat, lng) {
    return `<b>${esc(title)}</b><br>${lines.filter(Boolean).map(esc).join('<br>')}<br><a href="${kakaoLink(title, lat, lng)}" target="_blank" rel="noopener">카카오맵 길찾기</a>`;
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
  function rowHtml({ id, cls = '', cell, title, meta }) {
    const sel = id && state.sel === id ? ' sel' : '';
    const idAttr = id ? ` data-id="${esc(id)}"` : '';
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

  // ---------- 탭별 화면: { html, points, lead } ----------
  function renderSpots(n) {
    const wait = waiting('spots');
    if (wait) return { html: wait, points: [], lead: '' };
    const d = state.data.spots;
    const items = sortByStatus(d.rows.map((r, i) => ({ ...r, id: 's' + i, st: status(r.hours, n) })));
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
      ];
      return rowHtml({ id: it.id, cls: rowClass(it.st), cell: timeCell(it.st), title: esc(it.title), meta: metaHtml(bits) });
    });
    const points = items
      .filter((it) => it.lat && it.lng)
      .map((it) => ({ id: it.id, lat: it.lat, lng: it.lng, title: it.title, tone: tone(it.st), html: popup(it.title, [it.hours.raw, it.addr], it.lat, it.lng) }));
    return { html, points, lead };
  }

  function renderEvents(n) {
    const wait = waiting('events');
    if (wait) return { html: wait, points: [], lead: '' };
    const d = state.data.events;
    if (!d.rows.length) return { html: '<p class="msg">오늘 날짜로 등록된 행사가 없습니다.</p>', points: [], lead: '오늘 날짜로 등록된 문화행사가 없습니다.' };
    const items = sortByStatus(d.rows.map((r, i) => ({ ...r, id: 'e' + i, st: status(r.hours, n) })));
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
      return rowHtml({ id: it.id, cls: rowClass(it.st), cell: timeCell(it.st), title: esc(it.title), meta: metaHtml(bits) });
    });
    const points = items
      .filter((it) => it.lat && it.lng)
      .map((it) => ({ id: it.id, lat: it.lat, lng: it.lng, title: it.title, tone: tone(it.st), html: popup(it.title, [it.place, it.hours.raw], it.lat, it.lng) }));
    return { html, points, lead };
  }

  const man = (v) => (v === null ? '?' : v >= 10000 ? (v / 10000).toFixed(1).replace(/\.0$/, '') + '만' : v.toLocaleString('ko-KR'));

  function renderAreas() {
    const wait = waiting('areas');
    if (wait) return { html: wait, points: [], lead: '' };
    const rows = state.data.areas.rows.map((r, i) => ({ ...r, id: 'a' + i, youth: r.ok ? Math.round(((r.rate20 || 0) + (r.rate30 || 0)) * 10) / 10 : -1 }));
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
      .map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, title: r.name, tone: 'open', html: popup(r.name, [`20·30대 ${r.youth}%, 혼잡도 ${r.congest}`, r.stations.slice(0, 3).join(', ')], r.lat, r.lng) }));
    return { html, points, lead };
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
  function render() {
    const n = now();
    const out = { spots: renderSpots, areas: renderAreas, events: renderEvents, trains: renderTrains }[state.tab](n);
    renderSign(n, out.lead);
    // 막차 탭에서 입력 중인 검색어의 커서를 지키며 목록을 갈아 끼운다
    const list = $('#list');
    const typing = document.activeElement && document.activeElement.id === 'stationFilter';
    const scroll = list.scrollTop;
    list.innerHTML = out.html;
    list.scrollTop = scroll;
    if (typing) {
      const f = $('#stationFilter');
      f.focus();
      f.setSelectionRange(f.value.length, f.value.length);
    }
    if (mapView && out.points) {
      const key = state.tab + '|' + out.points.map((p) => p.id + p.tone).join(',');
      if (key !== lastPointsKey) {
        mapView.set(out.points);
        lastPointsKey = key;
      }
    }
  }

  // ---------- 조작 ----------
  function loadTab(tab) {
    if (tab === 'spots' && !state.data.spots) load('spots', '/api/spots');
    if (tab === 'events' && !state.data.events) load('events', '/api/events');
    if (tab === 'areas' && !state.data.areas) load('areas', '/api/areas');
    if (tab === 'trains' && !state.data.trains) load('trains', '/api/lasttrain?line=' + encodeURIComponent(state.line));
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
    if (mapView) mapView.focus(state.sel);
  });
  $('#list').addEventListener('change', (e) => {
    if (e.target.id === 'line') {
      state.line = e.target.value;
      delete state.data.trains;
      load('trains', '/api/lasttrain?line=' + encodeURIComponent(state.line));
      render();
    }
  });
  $('#list').addEventListener('input', (e) => {
    if (e.target.id === 'stationFilter') {
      state.stationFilter = e.target.value.trim();
      render();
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
