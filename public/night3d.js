/* 입체 밤 지도.
   서울을 어두운 모형으로 그리고, 지금 열려 있는 곳마다 빛기둥을 세운다.
   기둥 높이는 닫을 때까지 남은 시간(동네 탭에서는 20·30대 비율)이다.
   지형은 OpenStreetMap 자료(data/seoul.json, dev/build_geo.mjs 로 만듦), 그리기는 three.js. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// 경도·위도 → 모형 좌표. 1 = 1km, 동쪽이 +x, 남쪽이 +z.
const LNG0 = 126.99;
const LAT0 = 37.555;
const xz = (lng, lat) => [(lng - LNG0) * 88.3, -(lat - LAT0) * 111.0];

// 밤에 높은 데서 내려다본 도시의 빛깔: 어두운 남회색 땅, 가로등 빛깔의 점, 검은 강
const COL = {
  sky: 0x0d1524,
  land: 0x172135,
  dotWarm: 0x8a6c35,
  dotCool: 0x58647c,
  gu: 0x3d4c6b,
  edge: 0x97a4c0,
  river: 0x080d18,
  bank: 0x34486e,
  hill: 0x263249,
  tower: 0x55637f,
  open: 0xffd400,
  soon: 0xff4a36,
  off: 0x8792ab,
};
const LIFT = 2.4; // 산과 건물 높이는 실제의 2.4배로 과장한다
const CENTER = new THREE.Vector3(-1.6, 0, -1.2);

// 이름, 위도, 경도, 높이(m), 밑면 반지름(km)
const HILLS = [
  ['북한산', 37.6588, 126.9779, 836, 4.6],
  ['도봉산', 37.6989, 127.0155, 740, 3.2],
  ['수락산', 37.6993, 127.081, 638, 3.0],
  ['불암산', 37.6641, 127.0966, 508, 2.2],
  ['관악산', 37.4452, 126.9638, 632, 4.2],
  ['청계산', 37.4238, 127.0431, 618, 3.6],
  ['남산', 37.5512, 126.9882, 262, 1.5],
  ['인왕산', 37.5849, 126.9577, 338, 1.3],
  ['북악산', 37.5935, 126.9739, 342, 1.3],
  ['아차산', 37.5713, 127.1035, 296, 1.5],
  ['우면산', 37.4686, 127.0087, 293, 1.6],
];
const HILL_NAMES = ['북한산', '관악산']; // 남산은 구 이름과 겹쳐서 탑으로만 알아보게 한다

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - Math.pow(1 - t, 3);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 늘 같은 모양이 나오는 난수
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function inside(x, z, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
function distToLine(x, z, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1];
    const [bx, bz] = line[i];
    const dx = bx - ax;
    const dz = bz - az;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1e-9), 0, 1);
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export async function createNightView(el, opts = {}) {
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

  const res = await fetch('data/seoul.json');
  if (!res.ok) throw new Error('서울 지형 자료를 받지 못했습니다');
  const geoData = await res.json();
  // 바닥 글씨를 서울남산체로 그리려면 글꼴이 먼저 와 있어야 한다
  if (document.fonts && document.fonts.load) {
    await Promise.race([document.fonts.load('700 64px "Seoul Namsan"'), new Promise((r) => setTimeout(r, 2500))]).catch(() => {});
  }

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(COL.sky);
  const canvas = renderer.domElement;
  canvas.className = 'n3d-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '서울 입체 지도. 지금 열려 있는 곳이 빛기둥으로 서 있습니다.');
  el.appendChild(canvas);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(COL.sky, 70, 170);
  const camera = new THREE.PerspectiveCamera(34, 1, 0.5, 400);
  scene.add(new THREE.HemisphereLight(0xaab6d0, 0x0d1524, 1.5));
  const moon = new THREE.DirectionalLight(0xdfe6ff, 1.9);
  moon.position.set(-30, 40, -20);
  scene.add(moon);

  // ---------- 땅 ----------
  const world = new THREE.Group();
  scene.add(world);
  const toRing = (ring) => ring.map(([lng, lat]) => xz(lng, lat));
  const seoulRings = geoData.seoul.map(toRing);
  const river = geoData.river.map(([lng, lat]) => xz(lng, lat));
  const riverCurve = new THREE.CatmullRomCurve3(river.map(([x, z]) => new THREE.Vector3(x, 0, z)));
  const riverPts = riverCurve.getPoints(260).map((v) => [v.x, v.z]);
  const RIVER_HALF = 0.55;

  for (const ring of seoulRings) {
    const shape = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, -z)));
    const land = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: COL.land }));
    land.rotation.x = -Math.PI / 2;
    world.add(land);
  }

  // 전광판처럼 점으로 채운 서울 바닥 (한강 자리는 비운다)
  {
    const step = 0.46;
    const spots = [];
    for (let x = -22; x <= 19; x += step) {
      for (let z = -18; z <= 16; z += step) {
        if (!seoulRings.some((r) => inside(x, z, r))) continue;
        if (distToLine(x, z, riverPts) < RIVER_HALF + 0.12) continue;
        spots.push([x, z]);
      }
    }
    // 가로등처럼 따뜻한 빛 셋에 찬 빛 하나꼴로 섞는다 (꾸밈이며 자료가 아니다)
    const pick = seeded(11);
    const warm = [];
    const cool = [];
    for (const s of spots) (pick() < 0.72 ? warm : cool).push(s);
    const disc = new THREE.CircleGeometry(0.07, 10).rotateX(-Math.PI / 2);
    const m = new THREE.Matrix4();
    for (const [list, color] of [[warm, COL.dotWarm], [cool, COL.dotCool]]) {
      const dots = new THREE.InstancedMesh(disc, new THREE.MeshBasicMaterial({ color }), list.length);
      list.forEach(([x, z], i) => dots.setMatrixAt(i, m.makeTranslation(x, 0.02, z)));
      world.add(dots);
    }
  }

  // 한강: 중심선을 따라 띠를 깐다
  {
    const pos = [];
    const idx = [];
    riverPts.forEach(([x, z], i) => {
      const a = riverPts[Math.max(0, i - 1)];
      const b = riverPts[Math.min(riverPts.length - 1, i + 1)];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = -(b[1] - a[1]) / len;
      const nz = (b[0] - a[0]) / len;
      pos.push(x + nx * RIVER_HALF, 0.03, z + nz * RIVER_HALF, x - nx * RIVER_HALF, 0.03, z - nz * RIVER_HALF);
      if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    world.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: COL.river, side: THREE.DoubleSide })));
    for (const side of [0, 1]) {
      const pts = [];
      for (let i = side; i < pos.length / 3; i += 2) pts.push(new THREE.Vector3(pos[i * 3], 0.045, pos[i * 3 + 2]));
      world.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: COL.bank })));
    }
  }

  // 구 경계와 서울 경계
  const lineLoop = (ring, color, opacity, y) => {
    const g = new THREE.BufferGeometry().setFromPoints(ring.concat([ring[0]]).map(([x, z]) => new THREE.Vector3(x, y, z)));
    return new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
  };
  for (const gu of geoData.gu) for (const ring of gu.rings) world.add(lineLoop(toRing(ring), COL.gu, 0.75, 0.05));
  for (const ring of seoulRings) world.add(lineLoop(ring, COL.edge, 1, 0.06));

  // 바닥에 눕힌 글씨 (지도에 인쇄한 것처럼 보이게)
  const aniso = renderer.capabilities.getMaxAnisotropy();
  function groundText(text, x, z, km, color, opacity, yaw = 0) {
    const px = 72;
    const font = `700 ${px}px "Seoul Namsan", "Malgun Gothic", sans-serif`;
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    const w = Math.ceil(probe.measureText(text).width) + 24;
    const h = Math.ceil(px * 1.4);
    const tex = canvasTexture(w, h, (ctx) => {
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 12, h / 2 + 2);
    });
    tex.anisotropy = aniso;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry((km * w) / h, km), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2;
    const holder = new THREE.Group();
    holder.add(mesh);
    holder.position.set(x, 0.07, z);
    holder.rotation.y = yaw;
    return holder;
  }
  for (const gu of geoData.gu) {
    // 가장 큰 테두리의 무게중심에 구 이름을 놓는다
    const ring = toRing(gu.rings.reduce((a, b) => (b.length > a.length ? b : a)));
    let area = 0;
    let cx = 0;
    let cz = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      area += f;
      cx += (ring[j][0] + ring[i][0]) * f;
      cz += (ring[j][1] + ring[i][1]) * f;
    }
    world.add(groundText(gu.name, cx / (3 * area), cz / (3 * area), 0.78, '#8e9ab5', 0.7));
  }
  {
    // 한강 글씨는 여의도 동쪽 물길 위에, 물길 방향으로
    const at = riverPts.reduce((best, p, i) => (Math.abs(p[0] - 3.4) < Math.abs(riverPts[best][0] - 3.4) ? i : best), 0);
    const a = riverPts[Math.max(0, at - 6)];
    const b = riverPts[Math.min(riverPts.length - 1, at + 6)];
    world.add(groundText('한강', riverPts[at][0], riverPts[at][1], 0.8, '#a9b8d6', 0.95, -Math.atan2(b[1] - a[1], b[0] - a[0])));
  }

  // 산
  const rng = seeded(7);
  const hillMat = new THREE.MeshLambertMaterial({ color: COL.hill, flatShading: true });
  const hillTop = {};
  for (const [name, lat, lng, metres, radius] of HILLS) {
    const [x, z] = xz(lng, lat);
    const h = (metres / 1000) * LIFT;
    const g = new THREE.ConeGeometry(radius, h, 7, 2);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) > h / 2 - 1e-4) continue; // 꼭대기는 그대로
      const k = 0.82 + rng() * 0.36;
      p.setX(i, p.getX(i) * k);
      p.setZ(i, p.getZ(i) * k);
    }
    g.computeVertexNormals();
    const cone = new THREE.Mesh(g, hillMat);
    cone.position.set(x, h / 2, z);
    cone.rotation.y = rng() * Math.PI;
    world.add(cone);
    hillTop[name] = [x, h, z];
    if (HILL_NAMES.includes(name)) world.add(groundText(name, x, z + radius + 0.75, 0.72, '#b4bfd6', 0.9));
  }

  // 눈에 익은 건물 셋: N서울타워, 롯데월드타워, 63빌딩
  {
    const mat = new THREE.MeshLambertMaterial({ color: COL.tower, flatShading: true });
    const tip = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const [nx, ny, nz] = hillTop['남산'];
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.07, 0.237 * LIFT, 8), mat);
    mast.position.set(nx, ny + (0.237 * LIFT) / 2, nz);
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.09, 10), mat);
    deck.position.set(nx, ny + 0.237 * LIFT * 0.6, nz);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), tip);
    lamp.position.set(nx, ny + 0.237 * LIFT, nz);
    world.add(mast, deck, lamp);

    const [lx, lz] = xz(127.1026, 37.5126);
    const lotte = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.19, 0.555 * LIFT, 4), mat);
    lotte.position.set(lx, (0.555 * LIFT) / 2, lz);
    lotte.rotation.y = Math.PI / 4;
    const lotteLamp = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), tip);
    lotteLamp.position.set(lx, 0.555 * LIFT, lz);
    world.add(lotte, lotteLamp);

    const [bx, bz] = xz(126.9403, 37.5198);
    const b63 = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.249 * LIFT, 0.12), mat);
    b63.position.set(bx, (0.249 * LIFT) / 2, bz);
    world.add(b63);
  }

  // ---------- 빛기둥 ----------
  const tex = {
    // 아래가 밝고 위로 갈수록 옅어지는 기둥 둘레 빛
    beam: canvasTexture(4, 128, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#2a2a2a');
      g.addColorStop(1, '#ffffff');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }),
    // 끝이 없는(24시간) 기둥: 위쪽이 하늘로 사라진다
    fade: canvasTexture(4, 128, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#000000');
      g.addColorStop(0.45, '#ffffff');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }),
    disc: canvasTexture(128, 128, (ctx, w) => {
      const g = ctx.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.25, 'rgba(255,255,255,0.45)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, w);
    }),
  };
  const shape = {
    core: new THREE.CylinderGeometry(0.085, 0.085, 1, 10, 1, true),
    glow: new THREE.CylinderGeometry(0.36, 0.36, 1, 18, 1, true),
    cap: new THREE.SphereGeometry(0.16, 14, 10),
    halo: new THREE.PlaneGeometry(3.6, 3.6).rotateX(-Math.PI / 2),
    ring: new THREE.RingGeometry(0.2, 0.33, 28).rotateX(-Math.PI / 2),
    hit: new THREE.CylinderGeometry(0.6, 0.6, 1, 8),
    pick: new THREE.RingGeometry(0.55, 0.68, 40).rotateX(-Math.PI / 2),
  };
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const beams = new THREE.Group();
  scene.add(beams);
  const pickRing = new THREE.Mesh(shape.pick, new THREE.MeshBasicMaterial({ color: 0xffffff }));
  pickRing.visible = false;
  scene.add(pickRing);

  // ---------- 화면 위에 얹는 글씨 ----------
  const labels = document.createElement('div');
  labels.className = 'n3d-labels';
  const legend = document.createElement('ul');
  legend.className = 'n3d-legend';
  const info = document.createElement('div');
  info.className = 'n3d-info';
  info.hidden = true;
  const home = document.createElement('button');
  home.type = 'button';
  home.className = 'n3d-home';
  home.textContent = '서울 전체 보기';
  el.append(labels, legend, info, home);

  const entries = new Map(); // id → { p, group, rise, H, x, z, label, w, h }
  let selected = null;
  let anims = [];

  function buildPoint(p, grow) {
    const [x, z] = xz(p.lng, p.lat);
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    const lit = p.tone !== 'off';
    const H = lit ? 0.9 + clamp(p.h ?? 0.5, 0, 1) * 5.6 : 0;
    let rise = null;
    if (lit) {
      const color = p.tone === 'soon' ? COL.soon : COL.open;
      rise = new THREE.Group();
      const core = new THREE.Mesh(shape.core, new THREE.MeshBasicMaterial({ color, fog: false, transparent: Boolean(p.endless), alphaMap: p.endless ? tex.fade : null }));
      core.scale.y = H;
      core.position.y = H / 2;
      const glow = new THREE.Mesh(
        shape.glow,
        new THREE.MeshBasicMaterial({ color, fog: false, transparent: true, opacity: 0.42, alphaMap: tex.beam, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
      );
      glow.scale.y = H;
      glow.position.y = H / 2;
      rise.add(core, glow);
      if (!p.endless) {
        const cap = new THREE.Mesh(shape.cap, new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false }));
        cap.position.y = H;
        rise.add(cap);
      }
      const halo = new THREE.Mesh(shape.halo, new THREE.MeshBasicMaterial({ color, map: tex.disc, fog: false, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }));
      halo.position.y = 0.09;
      group.add(rise, halo);
      if (grow && !reduced) {
        rise.scale.y = 0.001;
        anims.push({ obj: rise, t0: performance.now() + entries.size * 45, dur: 700 });
      }
    } else {
      const ring = new THREE.Mesh(shape.ring, new THREE.MeshBasicMaterial({ color: COL.off }));
      ring.position.y = 0.09;
      group.add(ring);
    }
    const hit = new THREE.Mesh(shape.hit, hitMat);
    const hh = Math.max(H, 0.9);
    hit.scale.y = hh;
    hit.position.y = hh / 2;
    hit.userData.id = p.id;
    group.add(hit);
    beams.add(group);

    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'n3d-label ' + p.tone;
    label.dataset.id = p.id;
    label.innerHTML = `<b>${esc(p.title)}</b>${p.sub ? `<span>${esc(p.sub)}</span>` : ''}`;
    labels.appendChild(label);
    entries.set(p.id, { p, group, rise, H, x, z, label, w: label.offsetWidth, h: label.offsetHeight });
  }

  function clearPoints() {
    for (const e of entries.values()) {
      beams.remove(e.group);
      e.group.traverse((o) => {
        if (o.material && o.material !== hitMat) o.material.dispose();
      });
      e.label.remove();
    }
    entries.clear();
    anims = [];
  }

  // ---------- 보는 자리 ----------
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.screenSpacePanning = false;
  controls.minDistance = 5;
  controls.maxDistance = 110;
  controls.minPolarAngle = 0.12;
  controls.maxPolarAngle = 1.36;
  controls.zoomSpeed = 0.8;
  // 휴대폰에서는 위아래로 밀면 화면이 넘어가고, 옆으로 밀면 지도가 돈다
  if (coarse) canvas.style.touchAction = 'pan-y';

  const PHI = 0.94; // 수직에서 기운 각
  const THETA = -0.2; // 남쪽에서 살짝 서쪽으로 돌아선 자리
  function homeDistance() {
    const aspect = camera.aspect || 1;
    const t = Math.tan((camera.fov * Math.PI) / 360);
    return Math.max(23.5 / (t * aspect), 12.4 / t);
  }
  function place(target, dist, theta = THETA, phi = PHI) {
    controls.target.copy(target);
    camera.position.set(target.x + dist * Math.sin(phi) * Math.sin(theta), target.y + dist * Math.cos(phi), target.z + dist * Math.sin(phi) * Math.cos(theta));
    controls.update();
  }
  let fly = null;
  function flyTo(target, dist) {
    const off = camera.position.clone().sub(controls.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    if (reduced) {
      place(target, dist, sph.theta, sph.phi);
      kick();
      return;
    }
    fly = { t0: performance.now(), dur: 750, fromT: controls.target.clone(), toT: target.clone(), fromD: sph.radius, toD: dist, theta: sph.theta, phi: sph.phi };
    kick();
  }

  // ---------- 그리기 ----------
  let raf = 0;
  let until = 0;
  const v = new THREE.Vector3();
  function layout() {
    const w = el.clientWidth;
    const h = el.clientHeight;
    const placed = [];
    const order = [...entries.values()].sort((a, b) => rank(b) - rank(a));
    for (const e of order) {
      const isSel = e.p.id === selected;
      let show = isSel || e.p.tone !== 'off';
      if (show) {
        // 이름표 자리 후보: 기둥 꼭대기 위, 안 되면 기둥 중간의 오른쪽, 왼쪽
        v.set(e.x, e.H + 0.3, e.z).project(camera);
        const front = v.z < 1;
        const sx = (v.x * 0.5 + 0.5) * w;
        const sy = (-v.y * 0.5 + 0.5) * h;
        v.set(e.x, e.H * 0.5, e.z).project(camera);
        const mx = (v.x * 0.5 + 0.5) * w;
        const my = (-v.y * 0.5 + 0.5) * h;
        const spots = [
          [sx - e.w / 2, sy - e.h - 4],
          [mx + 12, my - e.h / 2],
          [mx - 12 - e.w, my - e.h / 2],
        ];
        let box = null;
        for (const [x0, y0] of isSel ? spots.slice(0, 1) : spots) {
          const b = [x0, y0, x0 + e.w, y0 + e.h];
          if (!(b[2] > 0 && b[0] < w && b[3] > 0 && b[1] < h)) continue;
          if (!isSel && placed.some((r) => b[0] < r[2] + 4 && b[2] > r[0] - 4 && b[1] < r[3] + 2 && b[3] > r[1] - 2)) continue;
          box = b;
          break;
        }
        show = front && Boolean(box);
        if (show) {
          placed.push(box);
          e.label.style.transform = `translate(${Math.round(box[0])}px, ${Math.round(box[1])}px)`;
        }
      }
      e.label.classList.toggle('hid', !show);
      e.label.classList.toggle('sel', isSel);
    }
  }
  const rank = (e) => (e.p.id === selected ? 1000 : e.p.tone === 'soon' ? 300 : e.p.tone === 'open' ? 200 - e.H : 0);

  function frame(now) {
    raf = 0;
    let busy = now < until;
    if (fly) {
      const k = clamp((now - fly.t0) / fly.dur, 0, 1);
      const s = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      place(v.copy(fly.fromT).lerp(fly.toT, s).clone(), fly.fromD + (fly.toD - fly.fromD) * s, fly.theta, fly.phi);
      if (k >= 1) fly = null;
      busy = true;
    } else if (controls.update()) {
      busy = true;
    }
    if (anims.length) {
      anims = anims.filter((a) => {
        const k = clamp((now - a.t0) / a.dur, 0, 1);
        a.obj.scale.y = Math.max(0.001, ease(k));
        return k < 1;
      });
      busy = true;
    }
    renderer.render(scene, camera);
    layout();
    if (busy) raf = requestAnimationFrame(frame);
  }
  function kick(ms = 0) {
    until = Math.max(until, performance.now() + ms);
    if (!raf) raf = requestAnimationFrame(frame);
  }
  controls.addEventListener('change', () => kick());

  let sized = false;
  function resize() {
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!sized) {
      sized = true;
      place(CENTER, homeDistance());
    }
    kick();
  }
  if (window.ResizeObserver) new ResizeObserver(resize).observe(el);
  else window.addEventListener('resize', resize);
  resize();

  // ---------- 고르기 ----------
  function showInfo(e) {
    info.hidden = !e;
    legend.hidden = Boolean(e);
    if (e) info.innerHTML = `<button type="button" class="n3d-x">닫기</button><div>${e.p.html}</div>`;
  }
  function select(id, fromUser) {
    const e = id ? entries.get(id) : null;
    selected = e ? id : null;
    pickRing.visible = Boolean(e);
    if (e) {
      pickRing.position.set(e.x, 0.11, e.z);
      flyTo(new THREE.Vector3(e.x, Math.min(e.H * 0.35, 2), e.z), Math.min(camera.position.distanceTo(controls.target), 19));
    }
    showInfo(e);
    kick();
    if (fromUser && opts.onPick) opts.onPick(selected);
  }

  const ray = new THREE.Raycaster();
  let down = null;
  canvas.addEventListener('pointerdown', (ev) => {
    down = [ev.clientX, ev.clientY];
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!down || Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) > 6) return;
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(beams.children, true).find((h) => h.object.userData.id);
    if (hit) select(hit.object.userData.id, true);
  });
  labels.addEventListener('click', (ev) => {
    const b = ev.target.closest('.n3d-label');
    if (b) select(b.dataset.id, true);
  });
  info.addEventListener('click', (ev) => {
    if (ev.target.closest('.n3d-x')) select(null, true);
  });
  home.addEventListener('click', () => {
    select(null, true);
    fly = null;
    const off = camera.position.clone().sub(controls.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    fly = reduced ? null : { t0: performance.now(), dur: 750, fromT: controls.target.clone(), toT: CENTER.clone(), fromD: sph.radius, toD: homeDistance(), theta: THETA, phi: PHI };
    if (reduced) place(CENTER, homeDistance());
    kick();
  });

  return {
    // points: [{ id, lat, lng, title, sub, tone: 'open'|'soon'|'off', h: 0~1, endless, html }]
    set(points, meta = {}) {
      const before = new Set(entries.keys());
      clearPoints();
      // 닫힌 곳부터 만들어 열린 곳 이름표가 위에 오게 한다
      for (const p of [...points].sort((a, b) => (a.tone === 'off' ? 0 : 1) - (b.tone === 'off' ? 0 : 1))) buildPoint(p, !before.has(p.id));
      legend.innerHTML = (meta.legend || []).map(([tone, text]) => `<li class="${tone}">${esc(text)}</li>`).join('');
      if (selected && !entries.has(selected)) {
        selected = null;
        pickRing.visible = false;
        showInfo(null);
      } else if (selected) {
        showInfo(entries.get(selected));
      }
      kick(900);
    },
    focus(id) {
      select(id, false);
    },
    relayout() {
      resize();
    },
  };
}
