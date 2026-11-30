// AI 일정 가져오기: 메모·txt·카톡 캡처에서 여행 날짜와 장소를 읽어 도코데 일정(JSON)으로 바꿔요.
// 필요한 환경 변수: ANTHROPIC_API_KEY, AI_MODEL (선택)
const dns = require('dns').promises, net = require('net');

const SYSTEM = `너는 한국인의 일본 여행 일정 메모를 구조화하는 도우미야.
사용자가 붙여 넣은 글이나 캡처 이미지(카톡 대화, 메모, 엑셀, 블로그)에서 여행 일정을 읽어 아래 JSON 하나만 출력해. 설명이나 코드 블록 없이 JSON만.

{"title":"여행 이름","start":"YYYY-MM-DD","end":"YYYY-MM-DD","stay":"숙소 이름 또는 빈 문자열",
 "days":[{"date":"YYYY-MM-DD","stops":[{"t":"HH:MM","n":"장소 이름(한국어)","ja":"일본어 또는 영어 공식 이름","city":"도시","m":"짧은 메모","todo":["할 일"]}]}],
 "notes":"읽지 못했거나 추측한 부분을 한국어 한두 문장으로"}

규칙:
- 날짜에 연도가 없으면 [오늘]보다 뒤에 오는 가장 가까운 날짜로 정해.
- "1일차", "둘째 날"처럼 날짜 대신 순서만 있으면 시작일을 알 수 있을 때만 날짜로 바꾸고, 모르면 [오늘] 기준 다음 달 1일부터라고 가정하고 notes에 적어.
- 시간이 없으면 그날 순서에 맞게 09:00부터 2시간 간격 정도로 추측해서 넣어.
- 한 장소는 실제로 찾아갈 수 있는 곳 하나만. "점심", "자유시간"처럼 장소가 없는 일은 바로 앞 장소의 todo로 넣어.
- 식당·카페·가게 이름도 장소로 넣어. 이동(전철 타기 등)은 장소로 넣지 말고 다음 장소의 m이나 todo에 짧게 적어.
- ja에는 지도 검색에 쓸 일본어 이름을 써 (예: 도톤보리 → 道頓堀). 모르면 영어 이름.
- 숙소가 있으면 stay에 넣고, 체크인처럼 숙소에 가는 일정도 장소로 넣어.
- end는 마지막 날짜. 여행은 30일을 넘지 않아.
- [페이지 스크립트 속 글]은 웹페이지 코드에서 뽑은 문자열이라 버튼 이름 같은 화면 문구가 섞여 있어. 날짜·시각·장소가 이어지는 부분만 일정으로 읽어.
- 후보·대안·추천 장소가 많은 자료면 하루에 실제로 갈 대표 일정만 stops에 넣고(하루 12곳 이하), 나머지 후보는 그 날 가까운 장소의 m에 짧게 적어. JSON이 길어져 끊기지 않게 m·todo는 짧게.
- 일정이 아니라고 판단되면 {"error":"일정을 찾지 못했어요"}만 출력해.`;

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!require('./_session').aiGate(req, res)) return; // 로그인 필수 + 하루 사용 한도
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(503).json({ error: 'no_key', message: 'AI로 일정 가져오기는 아직 준비 중이에요. 아래 새 여행 만들기로 날짜를 정하고 장소를 하나씩 넣어 주세요.' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  let text = String(body.text || '').slice(0, 20000);
  if (body.url) {
    try { text = (text + '\n\n[공유 페이지에서 읽은 글]\n' + await fetchPage(String(body.url).trim())).slice(0, 45000); }
    catch (e) { return res.status(422).json({ error: 'url', message: e.expose ? e.message : '주소에서 일정을 가져오지 못했어요. 주소가 맞는지, 로그인 없이 열리는 페이지인지 확인해 주세요.' }); }
  }
  const imgs = (Array.isArray(body.images) ? body.images : []).filter((im) => im && typeof im.data === 'string' && im.data.length < 1500000 && /^image\/(jpeg|png|webp)$/.test(im.media_type)).slice(0, 6);
  if (!text.trim() && !imgs.length) return res.status(400).json({ error: 'empty', message: '일정 글이나 캡처를 넣어 주세요.' });

  const today = String(body.today || '').match(/^\d{4}-\d{2}-\d{2}$/) ? body.today : new Date().toISOString().slice(0, 10);
  const content = imgs.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } }));
  content.push({ type: 'text', text: `[오늘] ${today}\n\n[일정 자료] (사용자가 직접 쓴 글이 공유 페이지 내용과 다르면 사용자 글을 우선해)\n${text.trim() || '(위 캡처 이미지를 읽어 주세요)'}` });

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 12000, system: SYSTEM, messages: [{ role: 'user', content }] })
    });
    const data = await r.json();
    if (!r.ok) {
      console.error('anthropic error', r.status, JSON.stringify(data).slice(0, 500));
      return res.status(502).json({ error: 'upstream', message: 'AI 응답을 받지 못했어요. 잠시 후 다시 해 주세요.' });
    }
    const out = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
    const plan = parsePlan(out);
    if (!plan) console.error('import parse fail', data.stop_reason, JSON.stringify(data.usage), text.length, out.slice(0, 300), '…', out.slice(-300));
    if (!plan) return res.status(422).json({ error: 'parse', message: '일정을 읽지 못했어요. 날짜와 장소가 보이게 다시 넣어 주세요.' });
    if (plan.error) return res.status(422).json({ error: 'not_plan', message: plan.error });
    return res.status(200).json({ plan: clean(plan) });
  } catch (e) {
    console.error(e);
    return res.status(502).json({ error: 'upstream', message: 'AI에 연결하지 못했어요. 잠시 후 다시 해 주세요.' });
  }
};

// 공유 링크(블로그·노션 공개 페이지 등)의 HTML을 받아 글자만 뽑아요.
// 서버가 대신 접속하므로 내부망 주소(localhost, 사설 IP 등)는 막아요.
const BLOCK = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]].forEach(([a, n]) => BLOCK.addSubnet(a, n, 'ipv4'));
[['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16]].forEach(([a, n]) => BLOCK.addSubnet(a, n, 'ipv6'));
function blockedIp(ip) {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) ip = v4[1];
  return BLOCK.check(ip, net.isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
function fail(m) { const e = new Error(m); e.expose = true; return e; }
async function checkUrl(raw) {
  let u; try { u = new URL(raw); } catch { throw fail('주소 형식이 올바르지 않아요. https://로 시작하는 주소를 넣어 주세요.'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw fail('http·https 주소만 가져올 수 있어요.');
  if (u.port && !['80', '443'].includes(u.port)) throw fail('이 주소는 가져올 수 없어요.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw fail('주소를 찾지 못했어요. 주소가 맞는지 확인해 주세요.');
  if (addrs.some((a) => blockedIp(a.address))) throw fail('이 주소는 가져올 수 없어요.');
  return u;
}
// shortcut: DNS 확인과 실제 접속 사이에 주소가 바뀌는 공격(DNS rebinding)은 못 막아요. 민감한 내부망과 같은 곳에 배포하면 고정 IP 접속으로 바꿔야 해요.
async function get(u, signal, max) {
  let r;
  for (let hop = 0; ; hop++) {
    r = await fetch(u, { redirect: 'manual', signal, headers: { 'user-agent': 'Mozilla/5.0 (compatible; DokodaeImport/1.0)' } });
    if (r.status < 300 || r.status >= 400) break;
    if (hop >= 3 || !r.headers.get('location')) throw fail('주소가 너무 여러 번 다른 곳으로 넘어가요.');
    u = await checkUrl(new URL(r.headers.get('location'), u).href);
  }
  if (!r.ok) throw fail(`페이지를 열지 못했어요 (${r.status}). 로그인 없이 열리는 공개 링크인지 확인해 주세요.`);
  const reader = r.body.getReader(), chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); size += value.length;
    if (size > max) { reader.cancel(); break; }
  }
  return { u, type: r.headers.get('content-type') || '', body: Buffer.concat(chunks).toString('utf8') };
}
async function fetchPage(raw) {
  const deadline = AbortSignal.timeout(12000);
  const page = await get(await checkUrl(raw), deadline, 2000000); // 2MB까지만 읽어요
  if (!/text\/(html|plain)|xhtml/i.test(page.type)) throw fail('웹페이지(글) 주소만 가져올 수 있어요.');
  // 탭·"1일차" 버튼 안 일정은 HTML이 아니라 JS 데이터에 들어 있는 경우가 많아서, 같은 사이트의 스크립트에서 글자도 뽑아요
  let js = '', n = 0;
  for (const [, attrs, code] of page.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const src = (attrs.match(/\bsrc\s*=\s*["']?([^"'\s>]+)/i) || [])[1];
    let c = code;
    if (src) {
      try {
        const su = new URL(src, page.u);
        if (su.host !== page.u.host || n++ >= 4) continue;
        c = (await get(await checkUrl(su.href), deadline, 1000000)).body;
      } catch (e) { continue; }
    }
    js += scriptText(c);
    if (js.length > 20000) break;
  }
  const t = htmlText(page.body);
  if (t.length + js.length < 30) throw fail('페이지에서 글을 거의 찾지 못했어요. 앱 안에서만 보이는 페이지라면 내용을 복사해 붙여 넣어 주세요.');
  return t.slice(0, 20000) + (js ? '\n\n[페이지 스크립트 속 글 (버튼·탭 안 내용일 수 있어요)]\n' + js.slice(0, 20000) : '');
}
// 스크립트에서 한글·일본어·시각·날짜가 든 문자열만 순서대로 뽑아요 (코드는 버려서 토큰을 아껴요)
function scriptText(code) {
  const out = [];
  for (const [m] of code.matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)) {
    let v = m.slice(1, -1).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
    if (/[가-힣ぁ-ヿ一-龯]|\d{1,2}[:/]\d{2}/.test(v)) out.push(/</.test(v) ? htmlText(v) : v.trim());
  }
  return out.length ? out.join(' | ') + '\n' : '';
}
function htmlText(h) {
  return h.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, '\t').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}
module.exports.htmlText = htmlText; module.exports.scriptText = scriptText; module.exports.checkUrl = checkUrl;

function parsePlan(s) {
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

const D = /^\d{4}-\d{2}-\d{2}$/, T = /^\d{1,2}:\d{2}$/;
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
function clean(p) {
  const days = (Array.isArray(p.days) ? p.days : []).filter((d) => d && D.test(d.date)).slice(0, 30).map((d) => ({
    date: d.date,
    stops: (Array.isArray(d.stops) ? d.stops : []).slice(0, 25).map((s) => ({
      t: T.test(String(s.t)) ? String(s.t).padStart(5, '0') : '09:00',
      n: str(s.n, 60), ja: str(s.ja, 80), city: str(s.city, 30), m: str(s.m, 200),
      todo: (Array.isArray(s.todo) ? s.todo : []).map((x) => str(x, 120)).filter(Boolean).slice(0, 10)
    })).filter((s) => s.n)
  }));
  const dates = days.map((d) => d.date).sort();
  let start = D.test(p.start) ? p.start : dates[0], end = D.test(p.end) ? p.end : dates[dates.length - 1];
  if (dates.length) { if (dates[0] < start) start = dates[0]; if (dates[dates.length - 1] > end) end = dates[dates.length - 1]; }
  return { title: str(p.title, 40) || '일본 여행', start, end, stay: str(p.stay, 60), days, notes: str(p.notes, 300) };
}
