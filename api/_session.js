// 로그인 세션: 서명한 쿠키 하나로 관리해요. (_ 로 시작하는 파일은 Vercel 함수로 배포되지 않아요)
// 필요한 환경 변수: AUTH_SECRET (긴 임의 문자열), FIREBASE_CONFIG (웹 앱 설정 JSON) 또는 예전 방식의 GOOGLE_CLIENT_ID,
// OWNER_EMAILS (선택, 쉼표로 구분)
const crypto = require('crypto');

const COOKIE = 'dk_s';
const MAX_AGE = 60 * 60 * 24 * 30; // 30일

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', process.env.AUTH_SECRET || '').update(data).digest('base64url');

// Firebase 웹 앱 설정 (공개해도 되는 값). 없으면 null
function fbConfig() {
  try {
    const c = JSON.parse(process.env.FIREBASE_CONFIG || 'null');
    return c && c.apiKey && c.projectId && c.authDomain ? { apiKey: c.apiKey, authDomain: c.authDomain, projectId: c.projectId, appId: c.appId || '' } : null;
  } catch (e) { return null; }
}

function configured() {
  return !!((process.env.GOOGLE_CLIENT_ID || fbConfig()) && process.env.AUTH_SECRET && process.env.AUTH_SECRET.length >= 16);
}

// Firebase 로그인 토큰(ID 토큰)을 구글 공개키로 확인해요. 맞으면 { uid, email, name, picture }
let CERTS = null, CERTS_AT = 0;
async function certs() {
  if (CERTS && Date.now() - CERTS_AT < 3600e3) return CERTS;
  const r = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  if (!r.ok) throw new Error('certs ' + r.status);
  CERTS = await r.json(); CERTS_AT = Date.now(); return CERTS;
}
async function verifyFirebaseToken(token) {
  const fc = fbConfig(); if (!fc || typeof token !== 'string') return null;
  const [h, p, sig] = token.split('.'); if (!h || !p) return null;
  let head, pay;
  try { head = JSON.parse(Buffer.from(h, 'base64url')); pay = JSON.parse(Buffer.from(p, 'base64url')); } catch (e) { return null; }
  const now = Date.now() / 1000;
  if (pay.aud !== fc.projectId || pay.iss !== 'https://securetoken.google.com/' + fc.projectId) return null;
  if (!pay.sub || pay.exp < now || pay.iat > now + 300) return null;
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) { if (head.alg !== 'none') return null; } // 로컬 테스트 전용
  else {
    if (head.alg !== 'RS256' || !sig) return null;
    const pem = (await certs())[head.kid]; if (!pem) return null;
    const ok = crypto.createVerify('RSA-SHA256').update(h + '.' + p).verify(crypto.createPublicKey(pem), Buffer.from(sig, 'base64url'));
    if (!ok) return null;
  }
  if (pay.email && pay.email_verified === false) return null;
  return { uid: pay.sub, email: pay.email || '', name: pay.name || pay.email || '여행자', picture: pay.picture || '' };
}

function isOwner(email) {
  const list = String(process.env.OWNER_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  return !!email && list.includes(String(email).toLowerCase());
}

function issue(res, user) {
  const body = b64(JSON.stringify({ ...user, exp: Math.floor(Date.now() / 1000) + MAX_AGE }));
  const value = `${body}.${sign(body)}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE}`);
}

function clear(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}

function read(req) {
  if (!configured()) return null;
  const raw = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [body, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!body || !sig) return null;
  const want = sign(body);
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  try {
    const u = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!u.exp || u.exp < Date.now() / 1000) return null;
    return u;
  } catch (e) {
    return null;
  }
}

// AI 함수 공통 입구: 로그인한 사람만, 한 사람당 하루 AI_DAILY_LIMIT번(기본 30)까지. 주인(OWNER_EMAILS)은 제한 없음.
// 통과하면 사용자, 막히면 응답을 보내고 null.
// shortcut: 서버 인스턴스마다 따로 세는 메모리 카운터라 인스턴스가 여럿 뜨거나 재시작되면 한도가 느슨해져요. 사용자가 늘면 Firestore 같은 저장소에 세도록 바꿔야 해요.
const USE = new Map();
function aiGate(req, res) {
  if (!configured()) { res.status(503).json({ error: 'no_login', message: '로그인 설정이 없어 AI를 쓸 수 없어요.' }); return null; }
  const u = read(req);
  if (!u) { res.status(401).json({ error: 'need_login', message: '로그인하면 AI를 쓸 수 있어요.' }); return null; }
  if (isOwner(u.email)) return u;
  const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), c = USE.get(u.id);
  const n = c && c.day === day ? c.n : 0, max = Number(process.env.AI_DAILY_LIMIT) || 30;
  if (n >= max) { res.status(429).json({ error: 'limit', message: `AI는 하루 ${max}번까지 쓸 수 있어요. 내일 다시 해 주세요.` }); return null; }
  if (USE.size > 5000) USE.clear(); // 메모리가 끝없이 늘지 않게
  USE.set(u.id, { day, n: n + 1 });
  return u;
}

// Sonnet 5.5는 기본으로 생각(thinking)을 켜서, 짧은 max_tokens를 생각에 다 쓰면 빈 답이 와요. 바로 답만 받게 끄고 보내요.
// (between_tools는 Sonnet 5.5만 받아서 AI_MODEL을 다른 모델로 바꾸면 붙이지 않아요)
function aiModel() {
  const model = process.env.AI_MODEL || 'claude-sonnet-5-5';
  return model === 'claude-sonnet-5-5' ? { model, thinking: { type: 'between_tools' } } : { model };
}

module.exports = { configured, fbConfig, verifyFirebaseToken, isOwner, issue, clear, read, aiGate, aiModel };
