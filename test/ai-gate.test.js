// node --test test/ai-gate.test.js : AI 하루 사용 한도 점검
const test = require('node:test'), assert = require('node:assert');
process.env.AUTH_SECRET = 'x'.repeat(32); process.env.GOOGLE_CLIENT_ID = 'cid'; process.env.AI_DAILY_LIMIT = '2'; process.env.OWNER_EMAILS = 'boss@a.com';
const S = require('../api/_session.js');

function cookieFor(user) { let c = ''; S.issue({ setHeader: (k, v) => { c = v.split(';')[0]; } }, user); return { headers: { cookie: c } }; }
function res() { return { code: 200, status(c) { this.code = c; return this; }, json() { return this; } }; }

test('로그인 안 하면 막고, 하루 한도를 넘으면 429', () => {
  const r0 = res(); assert.equal(S.aiGate({ headers: {} }, r0), null); assert.equal(r0.code, 401);
  const req = cookieFor({ id: 'u1', email: 'a@a.com' });
  assert.ok(S.aiGate(req, res())); assert.ok(S.aiGate(req, res()));
  const r3 = res(); assert.equal(S.aiGate(req, r3), null); assert.equal(r3.code, 429);
});

test('주인은 한도 없음', () => {
  const req = cookieFor({ id: 'o1', email: 'boss@a.com' });
  for (let i = 0; i < 5; i++) assert.ok(S.aiGate(req, res()));
});
