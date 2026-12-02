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

/**
 * @param {string} raw 운영시간 원문
 * @returns {{raw:string, known:boolean, always:boolean, open:number|null, close:number|null, fromSunset:boolean, closedDows:number[], weekendVaries:boolean}}
 *   open·close 는 자정 기준 분. close 가 open 보다 작거나 같으면 다음 날 새벽에 끝난다는 뜻이다.
 */
export function parseHours(raw) {
  const s = String(raw || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const out = { raw: s, known: false, always: false, open: null, close: null, fromSunset: false, closedDows: [], weekendVaries: false };
  if (!s) return out;

  for (const m of s.matchAll(/매주\s*([일월화수목금토])요일[^,/*]{0,12}(?:휴관|휴무|휴장|휴원|정기휴)/g)) {
    out.closedDows.push(DOWS.indexOf(m[1]));
  }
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
