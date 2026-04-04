const http = require('http');

const data = JSON.stringify({
  model: 'gemini/gemini-3.1-pro-preview',
  messages: [{ role: 'user', content: 'hi' }]
});

const req = http.request({
  hostname: '47.237.194.136',
  port: 4000,
  path: '/v1/chat/completions',
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer flowmind-litellm-master',
    'Content-Length': Buffer.byteLength(data)
  }
}, (res) => {
  let body = '';
  res.on('data', chunk => body += chunk);
  res.on('end', () => console.log('Status:', res.statusCode, 'Body:', body));
});

req.on('error', (e) => console.error('Error:', e));
req.write(data);
req.end();
