import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHours } from '../lib/hours.mjs';

const cases = [
  ['5:00~22:00 (연중무휴)', { known: true, open: 300, close: 1320 }],
  ['화~일 09:00~21:00 * 매주 월요일 정기휴관, 계절별 운영시간 상이', { known: true, open: 540, close: 1260, closedDows: [1] }],
  ['평일 : 9:00 ~18:00 / 주말 : 경기 또는 행사시 운영시간에 따라 상이', { known: true, open: 540, close: 1080, weekendVaries: true }],
  ['운영 제한 없음', { known: true, always: true }],
  ['24시간 개방', { known: true, always: true }],
  ['연중무휴 * 타워내 개별시설 운영시간 상이', { known: false }],
  ['일몰 후 ~ 23:00', { known: true, fromSunset: true, close: 1380 }],
  ['일몰 후 15분 ~ 23시 (조명 점등)', { known: true, fromSunset: true, close: 1380 }],
  ['조명 23:00 소등', { known: true, fromSunset: true, close: 1380 }],
  ['18:00~익일 02:00', { known: true, open: 1080, close: 120 }],
  ['10시~22시', { known: true, open: 600, close: 1320 }],
  ['16:00~17:00', { known: true, open: 960, close: 1020 }],
  ['월-금 12:00~19:00, 토 11:00~17:00 (일)휴무', { known: true, open: 720, close: 1140 }],
  ['프로그램별 상이', { known: false }],
  ['11:00', { known: false }],
  ['', { known: false }],
];

for (const [raw, want] of cases) {
  test(`운영시간 읽기: "${raw}"`, () => {
    const got = parseHours(raw);
    for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${k}`);
  });
}
