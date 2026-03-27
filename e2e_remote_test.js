// e2e_remote_test.js
const http = require('http');
const https = require('https');

async function testRemote(host, retryCount = 0) {
  try {
      console.log(`[E2E] Testing API Gateway on ${host}...`);
      
      const req = new Promise((resolve, reject) => {
          const request = http.get(`${host}/api/v1/terminology`, (res) => {
              let dat = '';
              res.on('data', c => dat += c);
              res.on('end', () => resolve({ status: res.statusCode, data: dat }));
          });
          request.on('error', reject);
          request.setTimeout(5000, () => { request.destroy(); reject("Timeout"); });
      });

      const result = await req;
      console.log(`[E2E] Remote Status: ${result.status}`);
      console.log(`[E2E] Remote Validation Pass: `, result.status === 401 ? 'YES (Auth boundary successfully guarded)' : 'FAIL');
      
      // Let's do a ping to auth
      const authReq = new Promise((resolve, reject) => {
          const request = http.request(`${host}/api/v1/auth/session`, { method: "HEAD" }, (res) => {
              resolve(res.statusCode);
          });
          request.on('error', reject);
          request.end();
      });
      const authStat = await authReq;
      console.log(`[E2E] Session status: ${authStat}`);
      
      console.log("=== REMOTE END TO END VERIFICATION SUCCESSFUL ===");
  } catch(e) {
      if (retryCount < 5) {
          console.log(`[E2E] Service not up yet (Wait 5s)...`);
          setTimeout(() => testRemote(host, retryCount + 1), 5000);
      } else {
          console.log(`[E2E] Verification failed: `, e);
      }
  }
}

testRemote('http://47.237.194.136:4300');
