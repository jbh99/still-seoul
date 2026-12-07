// 아직서울 초안 서버. 설치할 패키지 없이 Node 18 이상에서 `node server.mjs` 로 실행한다.
// 서울 열린데이터광장 API 인증키는 서버에만 두고, 화면에는 가공한 결과만 내려 준다.
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { parseHours } from './lib/hours.mjs';
import { recommend, hasKey, CHOICES, DEFAULT_CHOICE, RecommendError } from './lib/recommend.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');

// .env 읽기 (KEY=값 형식만)
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const SEOUL_KEY = process.env.SEOUL_API_KEY || 'sample';
const IS_SAMPLE = SEOUL_KEY === 'sample';
const KAKAO_JS_KEY = process.env.KAKAO_JS_KEY || '';
const METRO_KEY = process.env.SEOUL_METRO_KEY || ''; // 실시간 지하철 인증키(일반 인증키와 따로 발급)
const PORT = Number(process.env.PORT || 8797);

// 실시간 도시데이터 121개 장소 가운데 청년 야간 상권 위주로 고른 곳.
// 샘플 키는 '광화문·덕수궁'만 조회된다.
const AREAS = ['성수카페거리', '홍대 관광특구', '연남동', '이태원 관광특구', '명동 관광특구', '동대문 관광특구', '종로·청계 관광특구', '광화문·덕수궁'];
const SAMPLE_AREA = '광화문·덕수궁';

// ---------- 공통 ----------
async function seoul(parts) {
  const url = `http://openapi.seoul.go.kr:8088/${SEOUL_KEY}/json/` + parts.map((p) => encodeURIComponent(p)).join('/');
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new Error('서울 열린데이터광장에 연결하지 못했습니다');
  }
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error('서울 열린데이터광장 응답을 읽지 못했습니다');
  }
  const result = body.RESULT;
  if (result && result.CODE && !/INFO-000/.test(result.CODE)) {
    const err = new Error(result.MESSAGE || result.CODE);
    err.code = result.CODE;
    throw err;
  }
  return body;
}

const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

function kstNow() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  // 새벽 5시 전은 화면과 같이 "전날 밤"으로 본다 (일요일 밤 00:30 → 일요일 막차·일요일 행사)
  const night = new Date(d.getTime() - (minutes < 300 ? 24 * 3600 * 1000 : 0));
  return {
    date: d.toISOString().slice(0, 10),
    dow: d.getUTCDay(),
    minutes,
    nightDate: night.toISOString().slice(0, 10),
    nightDow: night.getUTCDay(),
  };
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const first = (v) => (Array.isArray(v) ? v[0] : v) || {};
const strip = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- 야경명소 (OA-22579 viewNightSpot) ----------
async function getSpots() {
  return cached('spots', 6 * 3600 * 1000, async () => {
    const body = await seoul(['viewNightSpot', '1', IS_SAMPLE ? '5' : '200']);
    const data = body.viewNightSpot;
    const rows = data.row.map((r) => ({
      title: r.TITLE,
      category: r.SUBJECT_CD,
      addr: r.ADDR,
      lat: num(r.LA),
      lng: num(r.LO),
      free: r.FREE_YN,
      url: r.URL,
      subway: strip(r.SUBWAY),
      hours: parseHours(r.OPERATING_TIME),
    }));
    return { total: data.list_total_count, rows };
  });
}

// ---------- 문화행사 (OA-15486 culturalEventInfo) ----------
function mapEvent(r) {
  let lat = num(r.LAT);
  let lng = num(r.LOT);
  if (lat !== null && lng !== null && lat > 90) [lat, lng] = [lng, lat]; // 일부 행에서 위·경도가 뒤바뀌어 있음
  return {
    title: r.TITLE,
    category: r.CODENAME,
    gu: r.GUNAME,
    place: r.PLACE,
    start: String(r.STRTDATE || '').slice(0, 10),
    end: String(r.END_DATE || '').slice(0, 10),
    target: r.USE_TRGT,
    free: r.IS_FREE,
    lat,
    lng,
    url: r.HMPG_ADDR || r.ORG_LINK,
    hours: parseHours(r.PRO_TIME),
  };
}

async function getEvents(date) {
  return cached('events:' + date, 30 * 60 * 1000, async () => {
    const seen = new Map();
    let total = 0;
    // 날짜 조건으로 조회 (시작일이나 종료일이 그날인 행사)
    try {
      const body = await seoul(['culturalEventInfo', '1', IS_SAMPLE ? '5' : '300', ' ', ' ', date]);
      total = body.culturalEventInfo.list_total_count;
      for (const r of body.culturalEventInfo.row) seen.set(r.TITLE + r.PLACE, mapEvent(r));
    } catch (e) {
      if (e.code !== 'INFO-200') throw e;
    }
    // 인증키가 있으면 최근 등록 1,000건도 받아 기간 안에 그날이 들어가는 행사를 더한다
    if (!IS_SAMPLE) {
      try {
        const body = await seoul(['culturalEventInfo', '1', '1000']);
        for (const r of body.culturalEventInfo.row) {
          const ev = mapEvent(r);
          if (ev.start <= date && date <= ev.end) seen.set(r.TITLE + r.PLACE, ev);
        }
      } catch {
        /* 날짜 조건 결과만으로 계속 */
      }
    }
    const rows = [...seen.values()];
    return { total: Math.max(total, rows.length), rows };
  });
}

// ---------- 실시간 도시데이터 (OA-21285 citydata) ----------
async function getArea(name) {
  return cached('area:' + name, 5 * 60 * 1000, async () => {
    const body = await seoul(['citydata', '1', '5', name]);
    const c = body.CITYDATA;
    const p = first(c.LIVE_PPLTN_STTS);
    const cm = first(c.LIVE_CMRCL_STTS);
    const w = first(c.WEATHER_STTS);
    // 항목이 하나뿐이면 배열이 아닌 객체로 올 수 있어 배열로 맞춘다. 좌표는 서울 범위 밖 값(뒤바뀐 위경도 등)을 버린다.
    const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
    const inSeoul = (p) => p.lat > 37.4 && p.lat < 37.75 && p.lng > 126.7 && p.lng < 127.25;
    const stations = list(c.SUB_STTS).map((s) => ({ name: s.SUB_STN_NM, line: s.SUB_STN_LINE, lat: num(s.SUB_STN_Y), lng: num(s.SUB_STN_X) }));
    const food = (cm.CMRCL_RSB || []).filter((x) => x.RSB_LRG_CTGR === '음식·음료').reduce((a, x) => a + (num(x.RSB_MCT_CNT) || 0), 0);
    // 지도 위치는 지하철역 좌표. 역 자료가 비어 있는 장소(예: 연남동)는 그 장소 안 버스 정류장들의 가운데로 잡는다.
    const stops = list(c.BUS_STN_STTS).map((b) => ({ lat: num(b.BUS_STN_Y), lng: num(b.BUS_STN_X) })).filter((b) => b.lat && b.lng && inSeoul(b));
    const mid = (k) => stops.reduce((a, b) => a + b[k], 0) / stops.length;
    const pin = stations.find((s) => s.lat && s.lng && inSeoul(s)) || (stops.length ? { lat: Number(mid('lat').toFixed(6)), lng: Number(mid('lng').toFixed(6)) } : null);
    return {
      name: c.AREA_NM,
      ok: true,
      congest: p.AREA_CONGEST_LVL,
      message: p.AREA_CONGEST_MSG,
      popMin: num(p.AREA_PPLTN_MIN),
      popMax: num(p.AREA_PPLTN_MAX),
      rate20: num(p.PPLTN_RATE_20),
      rate30: num(p.PPLTN_RATE_30),
      time: p.PPLTN_TIME,
      forecast: (p.FCST_PPLTN || []).map((f) => ({ time: f.FCST_TIME, level: f.FCST_CONGEST_LVL, min: num(f.FCST_PPLTN_MIN), max: num(f.FCST_PPLTN_MAX) })),
      commerceLevel: cm.AREA_CMRCL_LVL || null,
      foodMerchants: food || null,
      stations: stations.map((s) => `${s.name}(${s.line}호선)`),
      lat: pin ? pin.lat : null,
      lng: pin ? pin.lng : null,
      sunset: w.SUNSET || null,
      temp: w.TEMP || null,
    };
  });
}

async function getAreas() {
  const rows = await Promise.all(
    AREAS.map(async (name) => {
      if (IS_SAMPLE && name !== SAMPLE_AREA) return { name, ok: false, reason: '인증키를 넣으면 조회됩니다' };
      try {
        return await getArea(name);
      } catch (e) {
        return { name, ok: false, reason: e.message };
      }
    }),
  );
  const sunset = rows.find((r) => r.ok && r.sunset)?.sunset || null;
  return { rows, sunset };
}

// ---------- 지하철 막차 (OA-15492 SearchFirstAndLastTrainbyLineServiceNew) ----------
const LINES = ['01호선', '02호선', '03호선', '04호선', '05호선', '06호선', '07호선', '08호선', '09호선'];

function hhmmssToMin(s) {
  const m = String(s || '').match(/^(\d{2})(\d{2})(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null; // "245300" = 다음 날 00:53 → 1493분
}

async function getLastTrains(line, dayType) {
  const key = `train:${line}:${dayType}`;
  const data = await lastTrainsCached(key, line, dayType);
  // 원본이 가끔 한 호선을 통째로 "자료 없음"으로 돌려준다. 빈 결과는 보관하지 않고 다음에 다시 묻는다.
  if (!data.rows.length) cache.delete(key);
  return data;
}
function lastTrainsCached(key, line, dayType) {
  return cached(key, 6 * 3600 * 1000, async () => {
    const rows = [];
    let total = 0;
    for (const dir of ['1', '2']) {
      try {
        const body = await seoul(['SearchFirstAndLastTrainbyLineServiceNew', '1', IS_SAMPLE ? '5' : '200', line, dir, dayType]);
        const data = body.SearchFirstAndLastTrainbyLineServiceNew;
        total += data.list_total_count;
        for (const r of data.row) {
          rows.push({ station: r.STTN, dir: r.UPLN_DNLN, last: hhmmssToMin(r.LSTTM_HRM), from: r.LSTTM_DPTRE_STTN, to: r.LSTTM_ARVL_STTN, first: hhmmssToMin(r.FSTT_HRM), firstTo: r.FSTT_ARVL_STTN });
        }
      } catch (e) {
        if (e.code !== 'INFO-200') throw e;
      }
    }
    return { total, rows };
  });
}

// ---------- 실시간 지하철 도착 (OA-12764 realtimeStationArrival) ----------
// 역 이름으로 지금 들어오는 열차를 받는다. 일반 인증키와 다른 "실시간 지하철 인증키"가 필요하다.
// 실시간 자료에서 괄호 이름까지 붙여야 조회되는 역
const ARRIVAL_NAMES = { 어린이대공원: '어린이대공원(세종대)', 총신대입구: '총신대입구(이수)', 숭실대입구: '숭실대입구(살피재)', 군자: '군자(능동)', 천호: '천호(풍납토성)', 굽은다리: '굽은다리(강동구민회관앞)', 몽촌토성: '몽촌토성(평화의문)', 서울대입구: '서울대입구(관악구청)', 월드컵경기장: '월드컵경기장(성산)', 광화문: '광화문(세종문화회관)', 안국: '안국', 응암: '응암순환(상선)' };
async function getArrivals(station, lineNo) {
  if (!METRO_KEY) return { ready: false, rows: [] };
  return cached(`arr:${station}:${lineNo}`, 15 * 1000, async () => {
    // 역 이름 표기가 자료마다 달라("어린이대공원(세종대)" / "어린이대공원") 받은 이름과 괄호를 뗀 이름을 차례로 물어본다
    const bare = station.replace(/\(.*?\)/g, '').trim();
    const names = [...new Set([station, bare, ARRIVAL_NAMES[bare]])].filter(Boolean);
    let list = [];
    for (const name of names) {
      const url = `http://swopenapi.seoul.go.kr/api/subway/${METRO_KEY}/json/realtimeStationArrival/0/20/${encodeURIComponent(name)}`;
      let body;
      try {
        body = await (await fetch(url, { signal: AbortSignal.timeout(15000) })).json();
      } catch {
        throw new Error('실시간 지하철 정보에 연결하지 못했습니다');
      }
      list = Array.isArray(body.realtimeArrivalList) ? body.realtimeArrivalList : [];
      if (list.length) break;
    }
    const rows = list
      .filter((r) => !lineNo || String(r.subwayId) === String(1000 + lineNo))
      .map((r) => ({
        dir: r.updnLine,
        to: r.bstatnNm,
        heading: r.trainLineNm,
        secs: num(r.barvlDt),
        msg: r.arvlMsg2,
        at: r.arvlMsg3,
        lastCar: String(r.lstcarAt) === '1',
        received: r.recptnDt,
      }));
    return { ready: true, rows };
  });
}

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

// 요청 본문(JSON)을 읽는다. 추천 요청은 후보 목록이 실려 오므로 크기를 제한한다.
function readJson(req, limit = 200 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new RecommendError(413, '요청이 너무 큽니다.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new RecommendError(400, '요청 형식이 맞지 않습니다.'));
      }
    });
    req.on('error', reject);
  });
}

// 추천은 요금이 드는 호출이라, 공개된 주소에서 남용되지 않게 한 시간에 받는 횟수를 막아 둔다
const REC_PER_HOUR = Number(process.env.REC_PER_HOUR || 30);
const recLog = [];
function allowRecommend() {
  const t = Date.now();
  while (recLog.length && t - recLog[0] > 3600 * 1000) recLog.shift();
  if (recLog.length >= REC_PER_HOUR) return false;
  recLog.push(t);
  return true;
}

export async function api(url, req, res) {
  const now = kstNow();
  if (url.pathname === '/api/recommend') {
    if (req.method !== 'POST') return send(res, 405, { error: 'POST로 요청하세요' });
    if (!allowRecommend()) return send(res, 429, { error: '추천 요청이 몰려 잠시 쉬고 있습니다. 조금 뒤에 다시 눌러 주세요.' });
    return send(res, 200, await recommend(await readJson(req)));
  }
  switch (url.pathname) {
    case '/api/config':
      return send(res, 200, {
        sample: IS_SAMPLE,
        kakaoJsKey: KAKAO_JS_KEY,
        metro: Boolean(METRO_KEY),
        lines: LINES,
        now,
        ai: { ready: hasKey(), choices: CHOICES.map(({ id, label }) => ({ id, label })), defaultChoice: DEFAULT_CHOICE },
      });
    case '/api/spots':
      return send(res, 200, await getSpots());
    case '/api/events': {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : now.nightDate;
      return send(res, 200, { date, ...(await getEvents(date)) });
    }
    case '/api/areas':
      return send(res, 200, await getAreas());
    case '/api/lasttrain': {
      const line = LINES.includes(url.searchParams.get('line')) ? url.searchParams.get('line') : '02호선';
      const q = url.searchParams.get('day');
      // 요일 구분: 1 평일, 2 토요일, 3 휴일·일요일 (공휴일 판별은 초안에서 하지 않음)
      const dayType = ['1', '2', '3'].includes(q) ? q : now.nightDow === 0 ? '3' : now.nightDow === 6 ? '2' : '1';
      return send(res, 200, { line, dayType, ...(await getLastTrains(line, dayType)) });
    }
    case '/api/arrivals': {
      const station = String(url.searchParams.get('station') || '').trim().slice(0, 30);
      const lineNo = Number(url.searchParams.get('line')) || 0;
      if (!station) return send(res, 400, { error: '역 이름이 없습니다' });
      return send(res, 200, { station, line: lineNo, ...(await getArrivals(station, lineNo)) });
    }
    default:
      return send(res, 404, { error: '없는 주소입니다' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(url, req, res);
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, { error: '접근할 수 없습니다' });
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') return send(res, 404, { error: '없는 주소입니다' });
    if (e instanceof RecommendError) return send(res, e.status, { error: e.message });
    send(res, 502, { error: e.message || '오류가 났습니다' });
  }
});

// 서버리스(Netlify Functions)에서 쓰는 입구: 주소·메서드·본문을 받아 { status, body } 를 돌려준다
export async function handleApi(pathAndQuery, method = 'GET', bodyText = '') {
  const url = new URL(pathAndQuery, 'http://localhost');
  const out = { status: 200, body: '' };
  const res = {
    writeHead(status) {
      out.status = status;
    },
    end(body) {
      out.body = body;
    },
  };
  const req = Readable.from(bodyText ? [Buffer.from(bodyText, 'utf8')] : []);
  req.method = method;
  try {
    await api(url, req, res);
  } catch (e) {
    if (e instanceof RecommendError) send(res, e.status, { error: e.message });
    else send(res, 502, { error: e.message || '오류가 났습니다' });
  }
  return out;
}

// `node server.mjs` 로 직접 켰을 때만 포트를 연다 (함수로 불러 쓸 때는 열지 않는다)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`아직서울 초안: http://127.0.0.1:${PORT}  (서울 API 키: ${IS_SAMPLE ? '샘플' : '인증키'}, 실시간 지하철 키: ${METRO_KEY ? '있음' : '없음'}, 카카오맵 키: ${KAKAO_JS_KEY ? '있음' : '없음'}, Claude 키: ${hasKey() ? '있음' : '없음'})`);
  });
}
