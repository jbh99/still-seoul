// 서울시 데이터의 운영시간·공연시간은 자유 문장이다.
// 여기서 "몇 시에 시작해 몇 시에 끝나는지"만 뽑아낸다. 읽지 못하면 known:false 로 두고 원문을 그대로 보여 준다.

const DOWS = '일월화수목금토';
const T = String.raw`(\d{1,2})\s*(?::|시)\s*(\d{2})?\s*분?`;
const SEP = String.raw`\s*(?:~|-|–|—|∼|부터)\s*(?:익일|다음\s*날)?\s*`;

const RANGE = new RegExp(T + SEP + T);
const SUNSET_TO = new RegExp(String.raw`(?:일몰|해\s*질|점등)[^~\-–—∼0-9]*(?:\d+\s*분\s*)?[^~\-–—∼0-9]*(?:~|-|–|—|∼|부터)\s*(?:익일)?\s*` + T);
const UNTIL = new RegExp(T + String.raw`\s*(?:까지|소등|종료|마감)`);

function toMin(h, m) {
  const hh = Number(h);
  const mm = m ? Number(m) : 0;
  if (!Number.isFinite(hh) || hh > 30 || mm > 59) return null;
  return hh * 60 + mm;
}

// ---------- 쉬는 요일 ----------
// 원문 표기가 제각각이다: "매주 월요일 정기휴관", "월요일 휴무", "(월 휴관)", "(일휴무)", "(일-월 휴무)",
// "(일,월, 공휴일 휴무)", "매주 일, 월 휴무", "매주 월요일, 1월 1일 휴관", "(월 공연없음)",
// "휴관 : 1월 1일, 매주 월요일", "휴관일: 월, 화".
// "1월 1일 휴관"·"추석 당일 휴관"처럼 날짜나 낱말 속의 '월'·'일'은 요일로 읽지 않는다(앞 글자가 숫자·한글이면 건너뜀).
// "매월 첫째(주) 월요일", "1, 3주 월요일", "마지막 주 월요일", "격주 월요일"은 매주 쉬는 것이 아니므로 넣지 않는다.
const NOT_WEEKLY = String.raw`(?<!(?:째(?:\s*주)?|마지막(?:\s*주)?|격주|\d\s*주)\s*)`;
const DASH = String.raw`[-~∼–—]`;
const DAY = String.raw`[일월화수목금토](?:요일)?`;
const DAY_ITEM = String.raw`(?:주말|${DAY}(?:\s*${DASH}\s*${DAY})?)`;
// 쉬는 날 목록에 요일과 섞여 나오는 날짜·명절. 목록으로는 이어 읽되 요일로는 세지 않는다.
const HOLIDAY = String.raw`(?:법정\s*공휴일|공휴일|국경일|신정|설날|추석|명절|연휴|당일|\d{1,2}\s*월\s*\d{1,2}\s*일)`;
const ITEM = String.raw`(?:(?:매주\s*)?${DAY_ITEM}|${HOLIDAY})`;
// 빗금은 붙여 쓴 것("토/일")만 목록 구분으로 본다. "화~일 / 공휴일 휴무"의 빗금은 문장 구분이다.
const DAY_SEP = String.raw`(?:\s*[,，·]\s*|/|\s*및\s*|\s+)`;
const OFF_WORD = String.raw`(?:(?:정기\s*)?(?:휴관|휴무|휴장|휴원)|정기\s*휴|공연\s*없음)`;
const DAYS_THEN_OFF = new RegExp(String.raw`(?:^|[^가-힣0-9])${NOT_WEEKLY}(${ITEM}(?:${DAY_SEP}${ITEM})*)\)?\s*${OFF_WORD}`, 'g');
const OFF_LABEL = /(?:휴관|휴무|휴장|휴원)일?\s*[:：]([^※*/|()\n]{0,40})/g;
// 휴관이 앞에 오는 표기: 바로 뒤에 시각이 붙은 요일("화요일~일요일 10:00")은 운영 요일이라 뺀다
const LABEL_ITEM = new RegExp(String.raw`${NOT_WEEKLY}(?<![가-힣0-9])(${DAY_ITEM})(?![가-힣])(?!\s*[-~∼–—\d])`, 'g');
const HOLIDAY_RE = new RegExp(HOLIDAY, 'g');
const DAY_RE = new RegExp(String.raw`주말|([일월화수목금토])(?:요일)?(?:\s*${DASH}\s*([일월화수목금토])(?:요일)?)?`, 'g');

// "일-월"처럼 이어진 요일은 사이 요일을 모두 넣는다 (월→화→…→일 순서)
function addDays(set, text) {
  for (const m of text.replace(HOLIDAY_RE, ' ').matchAll(DAY_RE)) {
    if (m[0] === '주말') {
      set.add(6).add(0);
      continue;
    }
    const a = DOWS.indexOf(m[1]);
    if (!m[2]) {
      set.add(a);
      continue;
    }
    const b = DOWS.indexOf(m[2]);
    for (let d = a; ; d = (d + 1) % 7) {
      set.add(d);
      if (d === b) break;
    }
  }
}

// "(단, 월요일이 공휴일인 경우 다음 날 휴관)", "(월요일이 공휴일이면 화요일 휴관)"처럼 조건이 붙은 휴관은
// 매주 쉬는 요일이 아니므로 그 구절을 지우고 읽는다. 구절은 쉼표·괄호까지만 지워 뒤에 오는 정기 휴관은 남긴다.
const CLAUSE = String.raw`[^()\n※*/|,，]`;
const CONDITIONAL = new RegExp(
  String.raw`(?<![가-힣])(?:단|다만)\s*(?:[,，]\s*|\s+)${CLAUSE}*?(?:경우|때|이면)\s*[,，]?${CLAUSE}*` +
    String.raw`|(?<=^|[\s(,，])(?:(?!휴관|휴무|휴장|휴원)${CLAUSE})*?(?:공휴일|명절|연휴)${CLAUSE}*?(?:경우|때|이면|인\s*날)\s*[,，]?${CLAUSE}*`,
  'g',
);

function closedDays(raw) {
  const s = raw.replace(CONDITIONAL, ' ').replace(/\(\s*\)/g, ' ');
  const set = new Set();
  for (const m of s.matchAll(/매주\s*([일월화수목금토])요일[^,/*]{0,12}(?:휴관|휴무|휴장|휴원|정기휴)/g)) set.add(DOWS.indexOf(m[1]));
  for (const m of s.matchAll(DAYS_THEN_OFF)) addDays(set, m[1]);
  for (const m of s.matchAll(OFF_LABEL)) {
    for (const d of m[1].matchAll(LABEL_ITEM)) addDays(set, d[1]);
  }
  return [...set].sort((x, y) => x - y);
}

/**
 * @param {string} raw 운영시간 원문
 * @returns {{raw:string, known:boolean, always:boolean, open:number|null, close:number|null, fromSunset:boolean, closedDows:number[], weekendVaries:boolean}}
 *   open·close 는 자정 기준 분. close 가 open 보다 작거나 같으면 다음 날 새벽에 끝난다는 뜻이다.
 */
export function parseHours(raw) {
  const s = String(raw || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const out = { raw: s, known: false, always: false, open: null, close: null, fromSunset: false, closedDows: [], weekendVaries: false };
  if (!s) return out;

  out.closedDows = closedDays(s);
  out.weekendVaries = /주말[^/]*상이/.test(s);

  const sunset = s.match(SUNSET_TO);
  const range = s.match(RANGE);
  if (sunset && (!range || sunset.index <= range.index)) {
    const close = toMin(sunset[1], sunset[2]);
    if (close !== null) return { ...out, known: true, fromSunset: true, close };
  }
  if (range) {
    const open = toMin(range[1], range[2]);
    let close = toMin(range[3], range[4]);
    if (open !== null && close !== null) {
      // "00:00~24:00"·"00:00~00:00"처럼 하루를 다 덮으면 종일 운영으로 본다 (자정 뒤에 '끝남'으로 보이지 않게)
      if (close - open >= 1440 || (open === 0 && close === 0)) return { ...out, known: true, always: true };
      if (close >= 1440) close -= 1440; // "24:00" 표기
      return { ...out, known: true, open, close };
    }
  }
  if (/24\s*시간|제한\s*없음|상시\s*(?:개방|운영|이용)/.test(s)) {
    return { ...out, known: true, always: true };
  }
  const until = s.match(UNTIL);
  if (until) {
    const close = toMin(until[1], until[2]);
    if (close !== null) return { ...out, known: true, fromSunset: true, close };
  }
  return out;
}
