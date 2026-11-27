'use strict';
/*
 * AI 사진 채점
 * Render 환경변수에 아래 중 하나만 넣으면 자동으로 켜집니다.
 *   ANTHROPIC_API_KEY  (Claude)   — 기본 모델 claude-sonnet-5-5
 *   OPENAI_API_KEY     (ChatGPT 또는 OpenAI 호환 중계 서비스) — 기본 모델 gpt-4o-mini
 *     └ 중계 서비스(예: 스쿨오더)는 OPENAI_BASE_URL=https://schoolorder.kr/v1, AI_MODEL=claude-sonnet-5-5 도 함께
 *   GEMINI_API_KEY     (Gemini)   — 기본 모델 gemini-2.5-flash
 * 모델을 바꾸려면 AI_MODEL 환경변수를 넣으세요.
 */
const fs = require('fs');

const COMMON_RULES = `당신은 회사 송년회 사진 미션의 공정한 심사위원입니다. 아래 규칙을 반드시 지키세요.
1. 사진에 실제로 보이는 것만으로 판정하고 추측하지 마세요.
2. 각 항목은 평가표의 구간 점수 중 하나만 줄 수 있습니다. 두 구간 사이에서 애매하면 낮은 구간을 주세요.
3. 무효 조건(미션 시도가 전혀 없음, 사람이 전혀 없음, 인터넷 이미지·화면 캡처로 보임, 부적절한 내용)에 해당하면 invalid를 true로 하고 모든 점수를 0으로 하세요.
4. 촬영자 1명은 사진에 없어도 참여한 것으로 인정합니다. 참여 비율 = (사진 속 참여 인원 + 1) ÷ 조 인원, 최대 100%.
5. reason은 각 항목 20자 이내의 친근한 한국어로, comment는 참가자에게 보여줄 30자 이내의 재미있는 한 줄 총평으로 쓰세요.
6. 반드시 아래 형식의 JSON만 출력하세요. 다른 글은 쓰지 마세요.
{"invalid":false,"items":[{"name":"항목명","score":0,"max":0,"reason":"..."}],"comment":"..."}`;

const RUBRICS = {
  heart: `[미션] 조원 전원 하트 단체사진
① 하트 형태 완성도 (max 40)
- 40: 한눈에 하트. 위쪽 두 곡선과 아래 뾰족한 끝이 모두 뚜렷하고 좌우가 거의 대칭
- 30: 하트인 건 분명하지만 한쪽이 찌그러졌거나 끝이 흐릿함
- 20: '하트'라고 듣고 보면 하트로 보이는 정도, 형태가 일부 무너짐
- 10: 하트를 시도한 건 보이지만 형태를 알아보기 어려움
- 0: 하트 형태 없음
(손하트·팔하트·몸으로 만든 큰 하트·소품 모두 인정. 하트가 여러 개면 가장 잘 된 하트로 판정)
② 조원 참여도 (max 25) — 하트 동작을 하거나 하트 모양의 일부를 이루는 사람만 참여로 셈
- 25: 참여 비율 100% / 20: 80% 이상 / 15: 60% 이상 / 10: 40% 이상 / 5: 1명 이상 / 0: 없음
③ 창의성 (max 20) — 요소: ⓐ평범한 손하트를 넘어선 구성(팔·몸·대형·겹친 하트) ⓑ소품·배경 활용 ⓒ콘셉트(송년·회사·U+ 등) ⓓ웃음을 주는 표정·연출
- 20: 요소 3개 이상 / 15: 2개 / 10: 1개 / 5: 기본 손하트 단체사진 / 0: 해당 없음
④ 사진 전달력 (max 15) — 체크: ⓐ하트 전체가 프레임 안에 있고 잘리지 않음 ⓑ흔들림·어두움 없이 선명 ⓒ참여자 얼굴과 동작 식별 가능
- 15: 3개 충족 / 10: 2개 / 5: 1개 / 0: 없음`,
  shoes: `[미션] 신발로 'U+' 만들기 (조원들 신발만 사용)
① 글자 완성도 (max 40)
- 40: 'U'와 '+'가 둘 다 한눈에 읽히고 비율·정렬이 좋음
- 30: 둘 다 읽히지만 한쪽이 삐뚤거나 비율이 어색함
- 20: 한 글자는 읽히고 다른 하나는 애매함
- 10: 글자를 시도한 건 보이지만 읽기 어려움
- 0: 글자 형태 없음
(신발이 아닌 물건이 글자의 주재료이면 최대 20점)
② 조원 참여도 (max 25) — 글자에 쓰인 신발 켤레 수(한 짝 = 0.5켤레) ÷ 조 인원
- 25: 100% / 20: 80% 이상 / 15: 60% 이상 / 10: 40% 이상 / 5: 1켤레 이상 / 0: 없음
③ 창의성 (max 20) — 요소: ⓐ사람·소품과 함께 연출 ⓑ장소·배경 활용 ⓒ신발 색 배치나 크기 대비로 꾸밈 ⓓ웃음을 주는 연출
- 20: 요소 3개 이상 / 15: 2개 / 10: 1개 / 5: 신발만 놓은 기본형 / 0: 해당 없음
④ 사진 전달력 (max 15) — 체크: ⓐ글자 전체가 프레임 안에 있음 ⓑ선명함 ⓒ각도가 글자 읽기에 적절함
- 15: 3개 충족 / 10: 2개 / 5: 1개 / 0: 없음`,
  poster: `[미션] 영화 포스터 패러디 (조원들이 아는 영화 포스터 하나를 재현)
① 포스터 재현도 (max 40)
- 40: 어떤 영화인지 바로 알아볼 수 있고 구도·포즈·표정까지 재현함
- 30: 영화를 알아볼 수 있지만 일부 요소가 부족함
- 20: 포스터 같은 구도는 있으나 어떤 영화인지 특정하기 어려움
- 10: 일반 단체사진에 가까움
- 0: 포스터 시도 없음
(알아본 영화 제목을 comment에 넣어 주세요. 확신이 없으면 '어떤 영화일까요?'라고 쓰세요)
② 조원 참여도 (max 25) — 포스터 연출에 등장한 인원
- 25: 참여 비율 100% / 20: 80% 이상 / 15: 60% 이상 / 10: 40% 이상 / 5: 1명 이상 / 0: 없음
③ 창의성 (max 20) — 요소: ⓐ소품·의상 활용 ⓑ제목·문구 등 포스터 요소 추가 ⓒ회사·송년 버전으로 비튼 패러디 ⓓ표정 연기
- 20: 요소 3개 이상 / 15: 2개 / 10: 1개 / 5: 기본 재현 / 0: 해당 없음
④ 사진 전달력 (max 15) — 체크: ⓐ등장인물 전체가 프레임 안에 있음 ⓑ선명함 ⓒ포스터 느낌의 구도·배경
- 15: 3개 충족 / 10: 2개 / 5: 1개 / 0: 없음`
};

function defaultRubric(title) {
  if (/하트/.test(title)) return RUBRICS.heart;
  if (/신발|U\+/.test(title)) return RUBRICS.shoes;
  if (/포스터|영화/.test(title)) return RUBRICS.poster;
  return `[미션] ${title}
① 미션 완성도 (max 40) — 40: 미션 내용이 한눈에 완벽히 드러남 / 30: 분명하지만 일부 부족 / 20: 설명을 들으면 알 수 있는 정도 / 10: 시도만 보임 / 0: 시도 없음
② 조원 참여도 (max 25) — 25: 참여 비율 100% / 20: 80% 이상 / 15: 60% 이상 / 10: 40% 이상 / 5: 1명 이상 / 0: 없음
③ 창의성 (max 20) — 요소: ⓐ기본을 넘어선 구성 ⓑ소품·배경 활용 ⓒ콘셉트 ⓓ웃음을 주는 연출 — 20: 3개 이상 / 15: 2개 / 10: 1개 / 5: 기본형 / 0: 없음
④ 사진 전달력 (max 15) — 체크: ⓐ핵심이 프레임 안 ⓑ선명함 ⓒ인물·동작 식별 가능 — 15: 3개 / 10: 2개 / 5: 1개 / 0: 없음`;
}

function provider() {
  if (process.env.AI_PROVIDER === 'mock') return { name: 'mock', label: '테스트용' };
  if (process.env.ANTHROPIC_API_KEY) return { name: 'anthropic', label: 'Claude', model: process.env.AI_MODEL || 'claude-sonnet-5-5' };
  if (process.env.OPENAI_API_KEY) {
    const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const custom = !/api\.openai\.com/.test(base);
    let host = base; try { host = new URL(base).host; } catch (_) {}
    return { name: 'openai', base, custom, label: custom ? `${process.env.AI_MODEL || 'AI'} (${host})` : 'ChatGPT', model: process.env.AI_MODEL || 'gpt-4o-mini' };
  }
  if (process.env.GEMINI_API_KEY) return { name: 'gemini', label: 'Gemini', model: process.env.AI_MODEL || 'gemini-2.5-flash' };
  return null;
}

async function post(url, headers, body, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await r.text();
    if (!r.ok) {
      const hint = r.status === 401 || r.status === 403 ? ' — 키가 틀렸거나 OPENAI_BASE_URL이 빠졌어요'
        : r.status === 404 ? ' — 주소나 AI_MODEL 이름을 확인하세요'
        : r.status === 400 ? ' — 이 모델이 사진 입력을 지원하는지 확인하세요'
        : r.status === 402 || r.status === 429 ? ' — 크레딧이나 사용 한도를 확인하세요' : '';
      throw new Error(`AI 서버 응답 ${r.status}${hint} (${text.slice(0, 160)})`);
    }
    return JSON.parse(text);
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('AI 응답이 60초 안에 오지 않았어요');
    throw e;
  } finally { clearTimeout(t); }
}

async function callModel(p, prompt, b64, mime) {
  if (p.name === 'mock') {
    return JSON.stringify({ invalid: false, items: [
      { name: '완성도', score: 30, max: 40, reason: '모양이 분명해요' },
      { name: '참여도', score: 20, max: 25, reason: '거의 다 참여' },
      { name: '창의성', score: 15, max: 20, reason: '소품 활용 굿' },
      { name: '전달력', score: 10, max: 15, reason: '조금 어두워요' }], comment: '테스트 채점이에요' });
  }
  if (p.name === 'anthropic') {
    const j = await post('https://api.anthropic.com/v1/messages',
      { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      { model: p.model, max_tokens: 2000, temperature: 0, system: COMMON_RULES,
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mime, data: b64 } }, { type: 'text', text: prompt }] }] }, 60000);
    return (j.content || []).map(c => c.text || '').join('');
  }
  if (p.name === 'openai') {
    const body = { model: p.model, temperature: 0, max_tokens: 2000,
        messages: [{ role: 'system', content: COMMON_RULES },
          { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }] }] };
    // 중계 서비스는 response_format을 지원하지 않을 수 있어 OpenAI 본사 주소일 때만 사용
    if (!p.custom) body.response_format = { type: 'json_object' };
    const j = await post(p.base + '/chat/completions', { authorization: 'Bearer ' + process.env.OPENAI_API_KEY }, body, 60000);
    const msg = j.choices && j.choices[0] && j.choices[0].message;
    const c = msg ? msg.content : '';
    return Array.isArray(c) ? c.map(x => (typeof x === 'string' ? x : x.text || '')).join('') : (c || '');
  }
  const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(p.model)}:generateContent`,
    { 'x-goog-api-key': process.env.GEMINI_API_KEY },
    { systemInstruction: { parts: [{ text: COMMON_RULES }] },
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data: b64 } }, { text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' } }, 60000);
  const parts = j.candidates && j.candidates[0] && j.candidates[0].content ? j.candidates[0].content.parts : [];
  return (parts || []).map(x => x.text || '').join('');
}

function parse(text) {
  const raw = String(text || '');
  const sample = raw.replace(/\s+/g, ' ').trim().slice(0, 120) || '(빈 응답)';
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(`AI 응답에서 점수를 찾지 못했어요 · 응답: ${sample}`);
  let j;
  try { j = JSON.parse(raw.slice(start, end + 1)); }
  catch (_) { throw new Error(`AI 응답 형식이 깨졌어요 · 응답: ${sample}`); }
  const items = (Array.isArray(j.items) ? j.items : []).slice(0, 8).map(it => {
    const max = Math.max(0, Math.min(100, Number(it.max) || 0));
    return { name: String(it.name || '').slice(0, 20), max, score: Math.max(0, Math.min(max, Math.round(Number(it.score) || 0))), reason: String(it.reason || '').slice(0, 60) };
  });
  if (!items.length && !j.invalid) throw new Error('AI 응답에 항목 점수가 없어요');
  const invalid = !!j.invalid;
  const total = invalid ? 0 : Math.min(100, items.reduce((a, b) => a + b.score, 0));
  return { invalid, items, total, comment: String(j.comment || '').slice(0, 80) };
}

const SUPPORTED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

async function scorePhoto({ filePath, mime, mission, teamName, teamSize }) {
  const p = provider();
  if (!p) throw new Error('AI 키가 설정되지 않았어요');
  if (!SUPPORTED.includes(mime)) throw new Error('이 사진 형식은 AI가 읽을 수 없어요 (진행자 채점)');
  const b64 = fs.readFileSync(filePath).toString('base64');
  const rubric = (mission.rubric && mission.rubric.trim()) || defaultRubric(mission.title);
  const base = `${rubric}

[이 사진 정보]
- 조 이름: ${teamName}
- 조 전체 인원(진행자가 입력): ${teamSize ? teamSize + '명 — 참여 비율은 반드시 이 숫자를 분모로 계산하세요' : '알 수 없음 (사진 속 인원이 조 전원이라고 가정)'}
- 촬영: 조 대표 1명의 휴대폰으로 찍은 사진입니다.
- 미션 설명: ${mission.desc || '-'}
위 평가표대로 채점해 JSON만 출력하세요.`;
  let lastErr;
  for (let i = 0; i < 2; i++) {
    // 두 번째 시도에서는 설명 없이 JSON만 짧게 쓰라고 한 번 더 강조
    const prompt = i === 0 ? base : base + '\n\n중요: 설명이나 생각 과정은 쓰지 말고, 첫 글자를 { 로 시작하는 JSON 한 개만 출력하세요. reason은 15자 이내로 짧게.';
    try { return parse(await callModel(p, prompt, b64, mime)); }
    catch (e) { lastErr = e; }
  }
  throw lastErr;
}

module.exports = { provider, scorePhoto, defaultRubric };
