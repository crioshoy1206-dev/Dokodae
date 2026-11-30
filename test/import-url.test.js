// node --test test/import-url.test.js : AI 일정 가져오기의 주소 검사·HTML 글자 뽑기 점검
const test = require('node:test'), assert = require('node:assert');
const { checkUrl, htmlText } = require('../api/import.js');

test('내부망·이상한 주소는 막는다', async () => {
  for (const u of ['http://localhost/', 'http://127.0.0.1/', 'http://10.1.2.3/', 'http://169.254.169.254/latest/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://192.168.0.1:8080/', 'file:///etc/passwd', 'ftp://example.com/', 'https://a:b@example.com/', 'nota url']) {
    await assert.rejects(checkUrl(u), (e) => e.expose, u);
  }
});

test('공개 IP 주소는 통과', async () => {
  assert.equal((await checkUrl('https://1.1.1.1/x')).hostname, '1.1.1.1');
});

test('HTML에서 글자만 뽑는다', () => {
  assert.equal(htmlText('<style>a{}</style><h1>하코다테</h1><p>12/27 &amp; 13:10</p><script>x()</script>'), '하코다테\n12/27 & 13:10');
});
