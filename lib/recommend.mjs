// Claude API로 "지금 갈 곳" 추천을 받는다. 공식 SDK(@anthropic-ai/sdk)를 쓴다.
// 화면이 보내는 후보 목록(서울 열린데이터에서 읽어 온 곳들) 안에서만 고르게 하고,
// 답은 JSON 스키마로 받아 화면의 목록·지도에 그대로 연결한다.

// 화면에서 고를 수 있는 모델과 추론 강도. 여기 없는 조합은 서버가 받지 않는다.
export const CHOICES = [
  { id: 'opus-high', model: 'claude-opus-5-5', effort: 'high', label: 'Opus 5.5 high' },
  { id: 'opus-medium', model: 'claude-opus-5-5', effort: 'medium', label: 'Opus 5.5 medium' },
  { id: 'opus-low', model: 'claude-opus-5-5', effort: 'low', label: 'Opus 5.5 low' },
  { id: 'sonnet-medium', model: 'claude-sonnet-5-5', effort: 'medium', label: 'Sonnet 5.5 medium' },
  { id: 'sonnet-low', model: 'claude-sonnet-5-5', effort: 'low', label: 'Sonnet 5.5 low' },
];
export const DEFAULT_CHOICE = 'opus-high';

export const hasKey = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

export class RecommendError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SYSTEM = `당신은 '아직서울'이라는 서울 야간 안내 서비스의 추천 담당입니다. 사용자는 밤에 서울에 있는 20·30대이고, 지금 바로 갈 수 있는 곳을 알고 싶어 합니다.

사용자 메시지에는 기준 시각, 사용자가 적은 바람(없을 수 있음), 막차 정보(없을 수 있음), 그리고 후보 목록이 JSON으로 들어 있습니다. 후보는 서울 열린데이터광장의 공공 자료에서 읽어 온 것이고, 추천은 이 목록 안에서만 합니다. 목록에 없는 장소나 목록에 없는 사실(분위기, 메뉴, 가격 등)은 확인할 방법이 없으므로 쓰지 않습니다.

고르는 기준:
- 방문 순서대로 최대 3곳을 고릅니다. 마땅한 곳이 적으면 1~2곳만 고르고, 없으면 picks를 빈 목록으로 두고 summary에 그 이유를 적습니다.
- 남은 시간이 짧은 곳을 앞에 두어 문 닫기 전에 볼 수 있게 합니다. minutes_left가 머무는 시간보다 짧은 곳은 고르지 않습니다.
- status가 '시간 모름'인 곳은 운영시간 문장을 읽지 못한 곳입니다. 고를 수는 있지만 reason에 운영시간 확인이 필요하다고 밝힙니다.
- kind가 '동네'인 후보는 지금 20·30대가 많이 모여 있는 지역입니다. 특정 가게가 아니라 그 동네로 가 보라는 뜻으로 추천합니다.
- 막차 정보가 있으면 머무는 시간의 합이 막차까지 남은 시간을 넘지 않게 하고, 빠듯하면 note에 알려 줍니다. 장소 사이 이동 시간 자료는 없으므로 여유를 두라고만 안내합니다.
- 후보의 last_train_here는 그 장소에서 가까운 역의 방향별 막차 시각과 남은 시간입니다. 방향마다 막차가 다르므로, 사용자가 막차를 정하지 않았으면 마지막 장소의 last_train_here에서 가장 이른 막차를 들어 돌아갈 시간을 note에 알려 주고 타는 방향의 막차를 확인하라고 덧붙입니다. '막차 끊김'인 곳을 마지막 장소로 고르면 note에 그 사실을 적습니다.

쓰는 방식: 한국어 존댓말로 짧고 구체적으로 씁니다. summary는 오늘 밤 동선을 한두 문장으로 요약합니다. reason은 후보 자료에 있는 사실(남은 시간, 무료 여부, 가까운 역과 막차, 20·30대 비율, 혼잡도)을 근거로 한 문장으로 씁니다. note에는 주의할 점을 한 문장으로 적고, 없으면 빈 문자열을 넣습니다. id는 후보의 id를 그대로 씁니다.`;

const SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          reason: { type: 'string' },
          stay_minutes: { type: 'integer' },
        },
        required: ['id', 'reason', 'stay_minutes'],
        additionalProperties: false,
      },
    },
    note: { type: 'string' },
  },
  required: ['summary', 'picks', 'note'],
  additionalProperties: false,
};

// 후보 한 건에서 받아들이는 항목. 그 밖의 항목은 버린다.
const FIELDS = ['id', 'kind', 'title', 'status', 'minutes_left', 'closes_at', 'opens_at', 'free', 'place', 'near', 'last_train_here', 'hours_text', 'youth_pct', 'congestion', 'people_now', 'forecast_22'];
const MAX_CANDIDATES = 80;
const MAX_FIELD = 600;
const MAX_WISH = 200;

function cleanCandidates(list) {
  if (!Array.isArray(list) || !list.length) throw new RecommendError(400, '추천할 후보가 없습니다. 목록을 먼저 받아 온 뒤 다시 시도하세요.');
  if (list.length > MAX_CANDIDATES) throw new RecommendError(400, `후보가 너무 많습니다 (${list.length}건, 최대 ${MAX_CANDIDATES}건).`);
  return list.map((c) => {
    const out = {};
    for (const k of FIELDS) {
      const v = c == null ? undefined : c[k];
      if (v === undefined || v === null || v === '') continue;
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
      else if (typeof v === 'string') {
        if (v.length > MAX_FIELD) throw new RecommendError(400, '후보 자료에 너무 긴 항목이 있습니다.');
        out[k] = v;
      }
    }
    if (!out.id || !out.title) throw new RecommendError(400, '후보 자료의 형식이 맞지 않습니다.');
    return out;
  });
}

let sdk = null;
async function loadSdk() {
  if (sdk) return sdk;
  let mod;
  try {
    mod = await import('@anthropic-ai/sdk');
  } catch {
    throw new RecommendError(503, 'Claude SDK가 설치돼 있지 않습니다. 이 폴더에서 npm install 을 한 번 실행하세요.');
  }
  const Anthropic = mod.default;
  // 인증키는 환경변수(ANTHROPIC_API_KEY)에서 SDK가 직접 읽는다. 시간 단위는 밀리초.
  sdk = { Anthropic, client: new Anthropic({ timeout: 180_000, maxRetries: 1 }) };
  return sdk;
}

/**
 * @param {{choice?:string, wish?:string, clock:string, dow:string, simulated?:boolean,
 *          home?:{station:string,to:string,last:string,minutes_left:number}|null, candidates:object[]}} input
 */
export async function recommend(input) {
  if (!hasKey()) throw new RecommendError(503, 'Claude API 키가 없습니다. .env 파일에 ANTHROPIC_API_KEY 를 넣고 서버를 다시 켜세요.');
  const choice = CHOICES.find((c) => c.id === (input.choice || DEFAULT_CHOICE));
  if (!choice) throw new RecommendError(400, '고를 수 없는 모델입니다.');
  const wish = typeof input.wish === 'string' ? input.wish.trim() : '';
  if (wish.length > MAX_WISH) throw new RecommendError(400, `바람은 ${MAX_WISH}자 안으로 적어 주세요.`);
  if (!/^\d{2}:\d{2}$/.test(input.clock || '')) throw new RecommendError(400, '기준 시각이 없습니다.');
  const candidates = cleanCandidates(input.candidates);
  const ids = new Set(candidates.map((c) => c.id));

  const home = input.home && typeof input.home === 'object' ? input.home : null;
  const homeLine = home && /^\d{2}:\d{2}$/.test(home.last || '') && Number.isFinite(home.minutes_left)
    ? `${String(home.station).slice(0, 30)}역 ${String(home.to).slice(0, 30)}행 ${home.last}, 지금부터 ${home.minutes_left}분 남음`
    : '지정하지 않음';
  const userText = [
    `기준 시각: ${input.clock} (${String(input.dow || '').slice(0, 1)}요일${input.simulated ? ', 사용자가 바꿔 본 시각' : ''})`,
    `사용자의 바람: ${wish || '적지 않음'}`,
    `막차: ${homeLine}`,
    '후보 목록(JSON):',
    JSON.stringify(candidates),
  ].join('\n');

  const { Anthropic, client } = await loadSdk();
  const started = Date.now();
  let response;
  try {
    response = await client.beta.messages.create({
      model: choice.model,
      max_tokens: 16000,
      // 안전 분류기가 요청을 거절하면 Anthropic이 권장하는 대체 모델로 같은 호출 안에서 다시 시도한다.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: choice.effort, format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: userText }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new RecommendError(401, 'Claude API 키가 올바르지 않습니다. 키를 다시 넣어 주세요.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new RecommendError(403, '이 키로는 이 모델을 쓸 수 없거나, 지금 접속한 지역에서 Claude API가 막혀 있습니다.');
    if (e instanceof Anthropic.RateLimitError) throw new RecommendError(429, 'Claude API 사용량 한도에 걸렸습니다. 잠시 뒤 다시 시도하세요.');
    if (e instanceof Anthropic.BadRequestError) throw new RecommendError(400, 'Claude API가 요청을 받지 않았습니다: ' + e.message);
    if (e instanceof Anthropic.APIConnectionError) throw new RecommendError(504, 'Claude API에 연결하지 못했거나 응답이 너무 늦었습니다. 다시 시도하세요.');
    if (e instanceof Anthropic.APIError) throw new RecommendError(502, `Claude API 오류 (${e.status}). 잠시 뒤 다시 시도하세요.`);
    throw e;
  }

  if (response.stop_reason === 'refusal') throw new RecommendError(422, 'Claude가 이 요청에는 답하지 않았습니다. 바람을 다르게 적어 다시 시도해 주세요.');
  if (response.stop_reason === 'max_tokens') throw new RecommendError(502, '답이 길어 중간에 끊겼습니다. 다시 시도해 주세요.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let out;
  try {
    out = JSON.parse(text);
  } catch {
    throw new RecommendError(502, 'Claude의 답을 읽지 못했습니다. 다시 시도해 주세요.');
  }

  return {
    summary: String(out.summary || ''),
    // 후보에 없는 id는 버린다
    picks: (Array.isArray(out.picks) ? out.picks : [])
      .filter((p) => p && ids.has(p.id))
      .slice(0, 3)
      .map((p) => ({ id: p.id, reason: String(p.reason || ''), stay_minutes: Number.isFinite(p.stay_minutes) ? p.stay_minutes : null })),
    note: String(out.note || ''),
    choice: choice.id,
    label: choice.label,
    servedBy: response.model, // 대체 모델이 답했으면 고른 모델과 다르다
    seconds: Math.round((Date.now() - started) / 100) / 10,
    usage: { input: response.usage.input_tokens, output: response.usage.output_tokens },
  };
}
