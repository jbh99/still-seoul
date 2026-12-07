import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHours } from '../lib/hours.mjs';

const cases = [
  ['5:00~22:00 (연중무휴)', { known: true, open: 300, close: 1320, closedDows: [] }],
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
  ['월-금 12:00~19:00, 토 11:00~17:00 (일)휴무', { known: true, open: 720, close: 1140, closedDows: [0] }],
  ['프로그램별 상이', { known: false }],
  ['11:00', { known: false }],
  ['', { known: false }],
  // 쉬는 요일: 서울시 자료에 실제로 있는 표기들
  ['월요일 휴관 / 화~금 9:00~18:00', { closedDows: [1] }],
  ['10:00~18:00 (월요일 휴관)', { known: true, open: 600, close: 1080, closedDows: [1] }],
  ['09:00~21:00 (입장마감 20:00) * 월요일 휴무', { known: true, close: 1260, closedDows: [1] }],
  ['10:00~18:00 * 휴관 : 1월 1일, 매주 월요일', { closedDows: [1] }],
  ['10:00~18:00 ※ 휴관일 : 매주 월요일, 1월 1일, 설날·추석 당일', { closedDows: [1] }],
  ['12:00~18:00 / 일요일 휴무', { closedDows: [0] }],
  ['11:00~19:00 (일-월 휴무, 일 예약제)', { closedDows: [0, 1] }],
  ['10:00~18:00 (일,월, 공휴일 휴무)', { closedDows: [0, 1] }],
  ['10:00~18:00, 매주 일, 월 휴무', { closedDows: [0, 1] }],
  ['화~토 19:30｜일 15:00 (월 공연없음)', { closedDows: [1] }],
  ['월-금 12:00~19:00, 토 11:00~17:00 (일휴무)', { closedDows: [0] }],
  ['10:00~17:00 (일요일, 월요일 휴관)', { closedDows: [0, 1] }],
  ['13:00 ~ 18:00 (월 휴관)', { closedDows: [1] }],
  ['화·목 19:30┃수·금 14:30, 19:30┃토·공휴일 14:00, 19:00┃일 15:00(월 공연 없음)', { closedDows: [1] }],
  ['화-일 10:00~18:00 ※ 월 휴관, 9.15.(화)부터 화,수,금,토,일 21:00까지', { open: 600, close: 1080, closedDows: [1] }],
  ['매주 화요일 휴장', { closedDows: [2] }],
  ['매주 월~수 휴관', { closedDows: [1, 2, 3] }],
  ['휴관일: 매주 월요일, 화~일 10:00~18:00', { closedDows: [1] }],
  // 날짜·명절·격주·조건부 대체 휴관은 매주 쉬는 요일이 아니다
  ['10:00~18:00 * 1월 1일, 설날·추석 당일 휴관', { closedDows: [] }],
  ['10:00~18:00 (매월 첫째 월요일 휴관)', { closedDows: [] }],
  ['공휴일 휴무', { closedDows: [] }],
  ['휴관일 : 1월 1일, 설날, 추석', { closedDows: [] }],
  ['10:00~18:00 매주 월요일 휴관 (단, 월요일이 공휴일인 경우 다음 날 화요일 휴관)', { closedDows: [1] }],
  // 2차 교차 검증(Gemini)에서 나온 경계 사례
  ['화~일 / 공휴일 휴무', { closedDows: [] }],
  ['토·일 10:00~17:00 (월~금, 공휴일 휴무)', { closedDows: [1, 2, 3, 4, 5] }],
  ['토/일 휴무', { closedDows: [0, 6] }],
  ['매월 첫째주 월요일 휴관', { closedDows: [] }],
  ['첫째 주 월요일 휴관', { closedDows: [] }],
  ['매월 1, 3주 월요일 휴관', { closedDows: [] }],
  ['10:00~18:00 월요일 휴관', { closedDows: [1] }],
  ['휴관일: 매주 월요일, 화요일~일요일 10:00~18:00', { closedDows: [1] }],
  ['휴관일: 월요일~수요일', { closedDows: [1, 2, 3] }],
  ['휴관일: 매주 월, 화', { closedDows: [1, 2] }],
  ['단, 기상 악화 때 운영 중단, 매주 월요일 휴관', { closedDows: [1] }],
  ['매주 월요일 휴관 (단,월요일이 공휴일인 경우 화요일 휴관)', { closedDows: [1] }],
  ['매주 월요일 휴관 (월요일이 공휴일인 경우 다음 날 화요일 휴관)', { closedDows: [1] }],
  ['매주 월요일 휴관 (단, 공휴일이 월요일이면 화요일 휴관)', { closedDows: [1] }],
  ['월요일(공휴일인 경우 다음날) 휴관', { closedDows: [1] }],
  ['매주 월요일, 1월 1일 휴관', { closedDows: [1] }],
  ['(일–월 휴무)', { closedDows: [0, 1] }],
  ['월요일 정기휴', { closedDows: [1] }],
  // 하루 종일: 자정 뒤에도 '끝남'이 아니다
  ['00:00~24:00', { known: true, always: true }],
  ['0:00 ~ 24:00', { known: true, always: true }],
  ['00시~24시', { known: true, always: true }],
  ['00:00~00:00', { known: true, always: true }],
  // 자정에 닫는 곳은 종일 운영이 아니다
  ['06:00 - 24:00', { known: true, always: false, open: 360, close: 0 }],
];

for (const [raw, want] of cases) {
  test(`운영시간 읽기: "${raw}"`, () => {
    const got = parseHours(raw);
    for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${k}`);
  });
}
