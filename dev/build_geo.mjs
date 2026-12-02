// 입체 지도에 쓰는 서울 지형을 만든다: 25개 구 경계, 서울 경계, 한강 중심선.
// 출처는 OpenStreetMap(ODbL, © OpenStreetMap 기여자)이고 Nominatim 검색으로 받는다. 결과는 public/data/seoul.json.
//   node dev/build_geo.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'data', 'seoul.json');
const UA = { 'user-agent': 'still-seoul-draft/0.1 (hackathon prototype)' };
const GU = ['종로구', '중구', '용산구', '성동구', '광진구', '동대문구', '중랑구', '성북구', '강북구', '도봉구', '노원구', '은평구', '서대문구', '마포구', '양천구', '강서구', '구로구', '금천구', '영등포구', '동작구', '관악구', '서초구', '강남구', '송파구', '강동구'];
const BOX = { s: 37.41, n: 37.72, w: 126.75, e: 127.2 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = ([x, y]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4];

// 꺾이는 정도가 작은 점을 덜어 낸다 (Douglas–Peucker)
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy || 1e-12;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const t = Math.max(0, Math.min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / len));
      const d = Math.hypot(pts[i][0] - ax - t * dx, pts[i][1] - ay - t * dy);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

async function boundary(query) {
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&polygon_geojson=1&polygon_threshold=0.0003&countrycodes=kr&limit=5&q=' + encodeURIComponent(query);
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${query}: HTTP ${res.status}`);
  const hit = (await res.json()).find((r) => r.category === 'boundary' && r.geojson && /Polygon/.test(r.geojson.type) && r.lat > BOX.s && r.lat < BOX.n && r.lon > BOX.w && r.lon < BOX.e);
  if (!hit) throw new Error(`${query}: 경계를 찾지 못함`);
  const polys = hit.geojson.type === 'Polygon' ? [hit.geojson.coordinates] : hit.geojson.coordinates;
  // 바깥 테두리만 쓴다
  return polys.map((p) => simplify(p[0], 0.0004).map(round)).filter((r) => r.length > 3);
}

async function river() {
  // 한강(OSM relation 5488151)의 중심선. Overpass 가 막힌 망에서도 받도록 Nominatim 으로 받는다.
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&polygon_geojson=1&polygon_threshold=0.0002&countrycodes=kr&limit=10&q=' + encodeURIComponent('한강');
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('한강: HTTP ' + res.status);
  const hit = (await res.json()).find((r) => r.category === 'waterway' && r.geojson && r.geojson.type === 'LineString');
  if (!hit) throw new Error('한강 중심선을 찾지 못함');
  let line = hit.geojson.coordinates;
  if (line[0][0] > line[line.length - 1][0]) line = line.slice().reverse(); // 서쪽에서 동쪽으로
  line = line.filter((p) => p[0] > BOX.w - 0.08 && p[0] < BOX.e + 0.12);
  console.log('한강 점', line.length);
  return line.map(round);
}

const out = { source: 'OpenStreetMap (ODbL), © OpenStreetMap 기여자', built: new Date().toISOString().slice(0, 10), gu: [] };
out.seoul = await boundary('서울특별시');
console.log('서울 경계 점', out.seoul.reduce((n, r) => n + r.length, 0));
for (const name of GU) {
  await sleep(1100); // Nominatim 이용 규칙: 1초에 한 번
  const rings = await boundary('서울특별시 ' + name);
  out.gu.push({ name, rings });
  console.log(name, rings.map((r) => r.length).join('+'));
}
out.river = await river();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
console.log('저장', OUT, Math.round(fs.statSync(OUT).size / 1024) + 'KB');
