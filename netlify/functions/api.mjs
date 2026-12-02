// Netlify 에 올렸을 때 /api/* 를 받는 함수. 하는 일은 server.mjs 와 같다.
// 인증키는 Netlify 사이트의 환경 변수(SEOUL_API_KEY, SEOUL_METRO_KEY, KAKAO_JS_KEY, ANTHROPIC_API_KEY)에서 읽는다.
import { handleApi } from '../../server.mjs';

export default async (req) => {
  const url = new URL(req.url);
  const body = req.method === 'POST' ? await req.text() : '';
  const out = await handleApi(url.pathname + url.search, req.method, body);
  return new Response(out.body, { status: out.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
};

export const config = { path: '/api/*' };
