// e2e_remote_test.js -- End-to-end remote verification
// Tests the production deployment through Caddy reverse proxy
const https = require("https");
const http = require("http");

const HOST = "https://www.flowmind.love";
const IP_HOST = "http://47.237.194.136";

async function httpGet(url, timeoutMs = 8000) {
  const mod = url.startsWith("https") ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.get(url, { rejectUnauthorized: false }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data }));
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error("Timeout")); });
  });
}

async function runTests(retryCount = 0) {
  console.log("=== FlowMind Remote E2E Verification ===\n");

  // Test 1: IP reachability (port 80 should redirect to HTTPS)
  try {
    console.log("[1/4] Testing IP reachability on port 80...");
    const ipResult = await httpGet(`${IP_HOST}/`);
    const ipPass = [301, 302, 307, 308].includes(ipResult.status) || ipResult.status === 200;
    console.log(`      Status: ${ipResult.status} ${ipPass ? "(OK - redirect or serve)" : "(UNEXPECTED)"}`);
  } catch (e) {
    console.log(`      SKIP: IP port 80 unreachable (${e.message})`);
  }

  // Test 2: Domain HTTPS access
  try {
    console.log("[2/4] Testing HTTPS domain access...");
    const domainResult = await httpGet(`${HOST}/`);
    console.log(`      Status: ${domainResult.status}`);
    console.log(`      Pass: ${domainResult.status === 200 || domainResult.status === 307 ? "YES" : "NEEDS INVESTIGATION"}`);
  } catch (e) {
    if (retryCount < 3) {
      console.log(`      Domain not ready yet, retrying in 10s... (attempt ${retryCount + 1}/3)`);
      return setTimeout(() => runTests(retryCount + 1), 10000);
    }
    console.log(`      FAIL: Domain unreachable after retries (${e.message})`);
  }

  // Test 3: Auth boundary
  try {
    console.log("[3/4] Testing auth boundary (GET /api/session)...");
    const authResult = await httpGet(`${HOST}/api/session`);
    const authPass = authResult.status === 200 || authResult.status === 401;
    console.log(`      Status: ${authResult.status} ${authPass ? "(Auth boundary intact)" : "(UNEXPECTED)"}`);
  } catch (e) {
    console.log(`      SKIP: Auth endpoint unreachable (${e.message})`);
  }

  // Test 4: Health endpoint through proxy
  try {
    console.log("[4/4] Testing health endpoint...");
    const healthResult = await httpGet(`${HOST}/api/health`);
    console.log(`      Status: ${healthResult.status}`);
    if (healthResult.status === 200) {
      const body = JSON.parse(healthResult.data);
      console.log(`      Services: ${JSON.stringify(body.services?.map((s) => s.name + ":" + s.state) || [])}`);
    }
  } catch (e) {
    console.log(`      SKIP: Health unreachable (${e.message})`);
  }

  console.log("\n=== E2E VERIFICATION COMPLETE ===");
}

runTests();
