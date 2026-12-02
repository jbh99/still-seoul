// 아직서울 초안 서버. 설치할 패키지 없이 Node 18 이상에서 `node server.mjs` 로 실행한다.
// 서울 열린데이터광장 API 인증키는 서버에만 두고, 화면에는 가공한 결과만 내려 준다.
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
  return {
    date: d.toISOString().slice(0, 10),
    dow: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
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
    const stations = (c.SUB_STTS || []).map((s) => ({ name: s.SUB_STN_NM, line: s.SUB_STN_LINE, lat: num(s.SUB_STN_Y), lng: num(s.SUB_STN_X) }));
    const food = (cm.CMRCL_RSB || []).filter((x) => x.RSB_LRG_CTGR === '음식·음료').reduce((a, x) => a + (num(x.RSB_MCT_CNT) || 0), 0);
    const pin = stations.find((s) => s.lat && s.lng) || null;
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
  return cached(`train:${line}:${dayType}`, 6 * 3600 * 1000, async () => {
    const rows = [];
    let total = 0;
    for (const dir of ['1', '2']) {
      try {
        const body = await seoul(['SearchFirstAndLastTrainbyLineServiceNew', '1', IS_SAMPLE ? '5' : '200', line, dir, dayType]);
        const data = body.SearchFirstAndLastTrainbyLineServiceNew;
        total += data.list_total_count;
        for (const r of data.row) {
          rows.push({ station: r.STTN, dir: r.UPLN_DNLN, last: hhmmssToMin(r.LSTTM_HRM), from: r.LSTTM_DPTRE_STTN, to: r.LSTTM_ARVL_STTN });
        }
      } catch (e) {
        if (e.code !== 'INFO-200') throw e;
      }
    }
    return { total, rows };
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

async function api(url, req, res) {
  const now = kstNow();
  if (url.pathname === '/api/recommend') {
    if (req.method !== 'POST') return send(res, 405, { error: 'POST로 요청하세요' });
    return send(res, 200, await recommend(await readJson(req)));
  }
  switch (url.pathname) {
    case '/api/config':
      return send(res, 200, {
        sample: IS_SAMPLE,
        kakaoJsKey: KAKAO_JS_KEY,
        lines: LINES,
        now,
        ai: { ready: hasKey(), choices: CHOICES.map(({ id, label }) => ({ id, label })), defaultChoice: DEFAULT_CHOICE },
      });
    case '/api/spots':
      return send(res, 200, await getSpots());
    case '/api/events': {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : now.date;
      return send(res, 200, { date, ...(await getEvents(date)) });
    }
    case '/api/areas':
      return send(res, 200, await getAreas());
    case '/api/lasttrain': {
      const line = LINES.includes(url.searchParams.get('line')) ? url.searchParams.get('line') : '02호선';
      const q = url.searchParams.get('day');
      // 요일 구분: 1 평일, 2 토요일, 3 휴일·일요일 (공휴일 판별은 초안에서 하지 않음)
      const dayType = ['1', '2', '3'].includes(q) ? q : now.dow === 0 ? '3' : now.dow === 6 ? '2' : '1';
      return send(res, 200, { line, dayType, ...(await getLastTrains(line, dayType)) });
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

server.listen(PORT, '127.0.0.1', () => {
  console.log(`아직서울 초안: http://127.0.0.1:${PORT}  (서울 API 키: ${IS_SAMPLE ? '샘플' : '인증키'}, 카카오맵 키: ${KAKAO_JS_KEY ? '있음' : '없음'}, Claude 키: ${hasKey() ? '있음' : '없음'})`);
});
