/* 아직서울 초안 화면. 서버(/api/*)가 서울 열린데이터광장에서 받아 온 자료를 "지금 시각" 기준으로 보여 준다. */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DOW = ['일', '월', '화', '수', '목', '금', '토'];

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
  // 이 PC의 시간대와 상관없이 항상 한국 시각으로 계산한다.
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
    if (h.closedDows.includes(n.nightDow)) return { kind: 'closed', text: '오늘 쉬는 날' };
    if (h.weekendVaries && (n.nightDow === 0 || n.nightDow === 6)) return { kind: 'unknown' };
    if (h.always) return { kind: 'open', left: Infinity };
    const open = h.fromSunset || h.open === null ? sunsetMin() : h.open;
    let close = h.close;
    if (close <= open) close += 1440;
    const t = n.nightMin;
    if (t >= open && t < close) return { kind: 'open', left: close - t, close };
    if (t < open) return { kind: 'later', open, text: hhmm(open) + ' 시작' };
    return { kind: 'closed', text: hhmm(close) + ' 종료' };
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

  function leafletView(el) {
    const map = L.map(el, { zoomControl: true }).setView([37.5665, 126.978], 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> 기여자',
    }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    const byId = new Map();
    return {
      name: 'OpenStreetMap',
      set(points) {
        layer.clearLayers();
        byId.clear();
        const ll = [];
        for (const p of points) {
          const m = L.circleMarker([p.lat, p.lng], {
            radius: p.on ? 8 : 6,
            color: p.on ? '#b9791a' : '#5b636d',
            weight: 2,
            fillColor: p.on ? '#f0b44c' : '#8a929c',
            fillOpacity: 0.9,
          }).bindPopup(p.html);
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
    let markers = [];
    const byId = new Map();
    return {
      name: '카카오맵',
      set(points) {
        markers.forEach((m) => m.setMap(null));
        markers = [];
        byId.clear();
        info.close();
        if (!points.length) return;
        const bounds = new K.LatLngBounds();
        for (const p of points) {
          const pos = new K.LatLng(p.lat, p.lng);
          const m = new K.Marker({ position: pos, title: p.title, opacity: p.on ? 1 : 0.55 });
          m.setMap(map);
          K.event.addListener(m, 'click', () => {
            info.setContent('<div style="padding:8px 10px;font-size:13px;color:#111;min-width:180px">' + p.html + '</div>');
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
        info.setContent('<div style="padding:8px 10px;font-size:13px;color:#111;min-width:180px">' + x.p.html + '</div>');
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
        $('#mapNote').textContent = '지도: 카카오맵';
        return;
      } catch (e) {
        $('#mapNote').textContent = '카카오맵을 불러오지 못해 OpenStreetMap으로 보여 줍니다. 카카오 개발자 사이트에 이 주소(도메인)가 등록돼 있는지 확인하세요.';
      }
    } else {
      $('#mapNote').textContent = '지도: OpenStreetMap (카카오맵 키를 .env에 넣으면 카카오맵으로 바뀝니다). 길찾기 링크는 카카오맵으로 열립니다.';
    }
    mapView = leafletView(el);
  }

  const kakaoLink = (title, lat, lng) => `https://map.kakao.com/link/to/${encodeURIComponent(title)},${lat},${lng}`;
  function popup(title, lines, lat, lng) {
    return `<b>${esc(title)}</b><br>${lines.filter(Boolean).map(esc).join('<br>')}<br><a href="${kakaoLink(title, lat, lng)}" target="_blank" rel="noopener">카카오맵 길찾기</a>`;
  }

  // ---------- 화면 ----------
  function sideHtml(st) {
    if (st.kind === 'open') {
      if (st.left === Infinity) return '<div class="big">24시간</div>';
      return `<div class="big">${span(st.left)} 남음</div><div class="sub">${hhmm(st.close)} 종료</div>`;
    }
    if (st.kind === 'later') return `<div class="big">${esc(st.text)}</div>`;
    if (st.kind === 'closed') return `<div class="big">${esc(st.text)}</div>`;
    return '<div class="sub">시간 확인 필요</div>';
  }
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
  const GROUP = { open: '지금 열려 있음', later: '아직 시작 전', unknown: '운영시간을 읽지 못한 곳 (원문 표시)', closed: '오늘은 끝남' };
  const GROUP_EVENT = { open: '지금 진행 중', later: '아직 시작 전', unknown: '시간을 읽지 못한 행사 (원문 표시)', closed: '오늘은 끝남' };

  function listHtml(items, metaOf, labels = GROUP, unit = '곳') {
    let html = '';
    let last = null;
    for (const it of items) {
      if (it.st.kind !== last) {
        const n = items.filter((x) => x.st.kind === it.st.kind).length;
        html += `<div class="group">${labels[it.st.kind]} · ${n}${unit}</div>`;
        last = it.st.kind;
      }
      const off = it.st.kind === 'closed' ? ' off' : '';
      const sel = state.sel === it.id ? ' sel' : '';
      html += `<div class="row${off}${sel}" data-id="${esc(it.id)}"><div class="main"><div class="title">${esc(it.title)}</div><div class="meta">${metaOf(it)}</div></div><div class="side">${sideHtml(it.st)}</div></div>`;
    }
    return html;
  }

  function loadingOrError(key) {
    if (state.error[key]) return `<p class="msg err">자료를 받지 못했습니다: ${esc(state.error[key])}</p>`;
    if (!state.data[key]) return '<p class="msg">서울 열린데이터광장에서 받아 오는 중…</p>';
    return null;
  }

  function renderSpots(n) {
    const wait = loadingOrError('spots');
    if (wait) return { html: wait, points: [] };
    const d = state.data.spots;
    const items = sortByStatus(
      d.rows.map((r, i) => ({ ...r, id: 's' + i, st: status(r.hours, n) })),
    );
    const html =
      `<div class="group">서울시 야경명소 ${d.total}곳 중 ${d.rows.length}곳을 받아 왔습니다</div>` +
      listHtml(items, (it) => {
        const bits = [it.category, it.free];
        if (it.st.kind === 'unknown' || it.st.kind === 'closed') bits.push(it.hours.raw);
        else if (it.subway) bits.push(it.subway);
        return esc(bits.filter(Boolean).join(' · '));
      });
    const points = items
      .filter((it) => it.lat && it.lng)
      .map((it) => ({ id: it.id, lat: it.lat, lng: it.lng, title: it.title, on: it.st.kind === 'open', html: popup(it.title, [it.hours.raw, it.addr], it.lat, it.lng) }));
    return { html, points };
  }

  function renderEvents(n) {
    const wait = loadingOrError('events');
    if (wait) return { html: wait, points: [] };
    const d = state.data.events;
    if (!d.rows.length) return { html: '<p class="msg">오늘 날짜로 등록된 행사가 없습니다.</p>', points: [] };
    const items = sortByStatus(d.rows.map((r, i) => ({ ...r, id: 'e' + i, st: status(r.hours, n) })));
    const html =
      `<div class="group">${esc(d.date)} 기준 행사 ${d.rows.length}건</div>` +
      listHtml(items, (it) => {
        const bits = [it.category, it.gu, it.place, it.free];
        const raw = it.hours.raw ? '<br>' + esc(it.hours.raw) : '';
        const link = it.url ? ` · <a href="${esc(it.url)}" target="_blank" rel="noopener">자세히</a>` : '';
        return esc(bits.filter(Boolean).join(' · ')) + link + raw;
      }, GROUP_EVENT, '건');
    const points = items
      .filter((it) => it.lat && it.lng)
      .map((it) => ({ id: it.id, lat: it.lat, lng: it.lng, title: it.title, on: it.st.kind === 'open', html: popup(it.title, [it.place, it.hours.raw], it.lat, it.lng) }));
    return { html, points };
  }

  const man = (v) => (v === null ? '?' : v >= 10000 ? (v / 10000).toFixed(1).replace(/\.0$/, '') + '만' : v.toLocaleString('ko-KR'));

  function renderAreas(n) {
    const wait = loadingOrError('areas');
    if (wait) return { html: wait, points: [] };
    const rows = state.data.areas.rows.map((r, i) => ({ ...r, id: 'a' + i, youth: r.ok ? Math.round(((r.rate20 || 0) + (r.rate30 || 0)) * 10) / 10 : -1 }));
    rows.sort((a, b) => b.youth - a.youth);
    const okCount = rows.filter((r) => r.ok).length;
    let html = `<div class="group">실시간 도시데이터 · 20·30대 비율이 높은 순 · ${okCount}곳 조회됨</div>`;
    for (const r of rows) {
      if (!r.ok) {
        html += `<div class="row plain off"><div class="main"><div class="title">${esc(r.name)}</div><div class="meta">${esc(r.reason)}</div></div></div>`;
        continue;
      }
      // 지금 시각 이후 22시 예측이 있으면 함께 보여 준다
      const f22 = r.forecast.find((f) => /22:00$/.test(f.time));
      const lines = [
        `지금 ${man(r.popMin)}~${man(r.popMax)}명 · 혼잡도 ${r.congest}`,
        f22 ? `22시 예측 ${man(f22.min)}~${man(f22.max)}명 (${f22.level})` : null,
        r.foodMerchants ? `음식·음료 가맹점 ${r.foodMerchants.toLocaleString('ko-KR')}곳 · 상권 ${r.commerceLevel}` : null,
        `${r.time} 기준`,
      ].filter(Boolean);
      const sel = state.sel === r.id ? ' sel' : '';
      html += `<div class="row${sel}" data-id="${r.id}"><div class="main"><div class="title">${esc(r.name)}</div><div class="meta">${lines.map(esc).join('<br>')}</div></div><div class="side"><div class="big">20·30대 ${r.youth}%</div><div class="sub">20대 ${r.rate20}% · 30대 ${r.rate30}%</div></div></div>`;
    }
    const points = rows
      .filter((r) => r.ok && r.lat && r.lng)
      .map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, title: r.name, on: true, html: popup(r.name, [`20·30대 ${r.youth}% · 혼잡도 ${r.congest}`, r.stations.slice(0, 3).join(', ')], r.lat, r.lng) }));
    return { html, points };
  }

  function renderTrains(n) {
    const lines = (state.config ? state.config.lines : [state.line]).map((l) => `<option value="${l}"${l === state.line ? ' selected' : ''}>${Number(l.slice(0, 2))}호선</option>`).join('');
    let html = `<div class="tools"><select id="line" aria-label="호선">${lines}</select><input id="stationFilter" type="search" placeholder="역 이름으로 찾기" value="${esc(state.stationFilter)}" aria-label="역 이름"></div>`;
    const wait = loadingOrError('trains');
    if (wait) return { html: html + wait, points: null };
    const d = state.data.trains;
    const dayName = { 1: '평일', 2: '토요일', 3: '휴일' }[d.dayType];
    const rows = d.rows
      .filter((r) => r.last !== null && (!state.stationFilter || r.station.includes(state.stationFilter)))
      .sort((a, b) => a.station.localeCompare(b.station, 'ko') || a.dir.localeCompare(b.dir));
    html += `<div class="group">${Number(d.line.slice(0, 2))}호선 ${dayName} 막차 · ${rows.length}건 (전체 ${d.total}건)</div>`;
    for (const r of rows) {
      const left = r.last - n.nightMin;
      const side = left > 0 ? `<div class="big">${hhmm(r.last)}</div><div class="sub">${span(left)} 남음</div>` : `<div class="big">${hhmm(r.last)}</div><div class="sub">끊김</div>`;
      html += `<div class="row plain${left > 0 ? '' : ' off'}"><div class="main"><div class="title">${esc(r.station)}역</div><div class="meta">${esc(r.to)}행 막차<br><button type="button" class="setbtn" data-home='${esc(JSON.stringify({ station: r.station, to: r.to, last: r.last, line: d.line }))}'>내 막차로 지정</button></div></div><div class="side">${side}</div></div>`;
    }
    if (!rows.length) html += '<p class="msg">조건에 맞는 역이 없습니다.</p>';
    return { html, points: null };
  }

  function renderHeader(n) {
    $('#clock').textContent = hhmm(n.min);
    $('#clockNote').textContent = `${DOW[n.dow]}요일 · ${n.simulated ? '바꿔 본 시각' : '현재 한국 시각'}`;
    const h = $('#home');
    if (state.home) {
      const left = state.home.last - n.nightMin;
      h.hidden = false;
      h.innerHTML =
        `내 막차: ${esc(state.home.station)}역 ${esc(state.home.to)}행 <b>${hhmm(state.home.last)}</b> — ` +
        (left > 0 ? `<b>${span(left)}</b> 남음` : '이미 끊겼습니다') +
        '<button type="button" id="homeClear">지우기</button>';
    } else {
      h.hidden = true;
    }
  }

  let lastPointsKey = '';
  function render() {
    const n = now();
    renderHeader(n);
    const out = { spots: renderSpots, areas: renderAreas, events: renderEvents, trains: renderTrains }[state.tab](n);
    // 막차 탭에서 입력 중인 검색어의 커서를 지키기 위해 목록만 갈아 끼운다
    const list = $('#list');
    const active = document.activeElement && document.activeElement.id === 'stationFilter';
    const scroll = list.scrollTop;
    list.innerHTML = out.html;
    list.scrollTop = scroll;
    if (active) {
      const f = $('#stationFilter');
      f.focus();
      f.setSelectionRange(f.value.length, f.value.length);
    }
    if (mapView && out.points) {
      const key = state.tab + '|' + out.points.map((p) => p.id + (p.on ? 1 : 0)).join(',');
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
      el.textContent = '지금은 서울 열린데이터광장의 샘플 키로 보고 있습니다. 항목마다 5건, 동네는 광화문·덕수궁만 나옵니다. .env 파일에 인증키를 넣으면 전체가 나옵니다.';
    }
    await initMap();
    loadTab('spots');
    load('areas', '/api/areas'); // 일몰 시각(조명 점등 기준)에도 쓰인다
    render();
    setInterval(render, 30000);
  })();
})();
