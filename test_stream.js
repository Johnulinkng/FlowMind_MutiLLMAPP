const http = require('http');

const data = JSON.stringify({
  q: "请翻译这份文档。如果用户没有明确语言要求，按照文档是英文就翻译成中文，是中文就翻译成英文，确保跟文档内格式一致\n\n[附件文档: test.txt]\nThis is a test document to translate.",
  sessionId: "test_session_123"
});

const req = http.request({
  hostname: '127.0.0.1',
  port: 4300,
  path: '/api/v1/legal/stream',
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Content-Length': data.length,
    // Add auth headers if needed, or bypass auth?
    // Actually the api-gateway requires auth!
  }
}, (res) => {
  let str = '';
  res.on('data', d => str += d);
  res.on('end', () => console.log('Response:', str.substring(0, 500)));
});

req.on('error', e => console.error(e));
req.write(data);
req.end();
