/**
 * E2E API test for FlowMind - Translation and Patent OA Analysis scenarios
 * Run: node scripts/e2e_test.mjs
 */
import https from "https";

const BASE_HOST = "www.flowmind.love";
let sessionCookie = "";

function request(method, path, bodyData, stream = false) {
  return new Promise((resolve, reject) => {
    const postData = bodyData ? JSON.stringify(bodyData) : null;
    const options = {
      hostname: BASE_HOST,
      port: 443,
      path,
      method,
      rejectUnauthorized: false,
      headers: {
        "Content-Type": "application/json",
        ...(postData ? { "Content-Length": Buffer.byteLength(postData) } : {}),
        ...(sessionCookie ? { "Cookie": sessionCookie } : {}),
      },
    };

    const req = https.request(options, (res) => {
      const sc = res.headers["set-cookie"];
      if (sc) {
        sessionCookie = sc.map(c => c.split(";")[0]).join("; ");
      }

      if (stream) {
        return resolve(res);
      }

      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });

    req.on("error", reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function streamSSE(path, label, timeoutMs = 90000) {
  console.log(`\nStreaming: ${path.substring(0, 120)}`);
  const res = await request("GET", path, null, true);
  console.log(`HTTP Status: ${res.statusCode}`);

  return new Promise((resolve) => {
    let totalText = "";
    let vfsUpdates = [];
    let chunks = 0;
    let done = false;
    let buf = "";

    const timer = setTimeout(() => {
      console.log("  [TIMEOUT]");
      resolve({ totalText, chunks, vfsUpdates, done });
    }, timeoutMs);

    res.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const ev = JSON.parse(line.slice(6).trim());
          const type = ev.type;
          if (type === "reply_chunk") {
            const text = ev.data?.text ?? "";
            totalText += text;
            chunks++;
            if (chunks <= 3) console.log(`  chunk[${chunks}]: ${text.substring(0, 80)}`);
          } else if (type === "vfs_update") {
            const p = ev.data?.path;
            const len = (ev.data?.content ?? "").length;
            console.log(`  [VFS_UPDATE] path=${p} content_len=${len}`);
            vfsUpdates.push({ path: p, len });
          } else if (type === "agent_status") {
            console.log(`  [STATUS] agent=${ev.data?.agent} status=${ev.data?.status} msg=${ev.data?.message ?? ""}`);
          } else if (type === "done") {
            done = true;
            clearTimeout(timer);
            console.log("  [DONE]");
            resolve({ totalText, chunks, vfsUpdates, done });
          } else {
            console.log(`  [${type.toUpperCase()}]`, JSON.stringify(ev.data).substring(0, 100));
          }
        } catch {}
      }
    });

    res.on("end", () => {
      clearTimeout(timer);
      resolve({ totalText, chunks, vfsUpdates, done });
    });
    res.on("error", (e) => {
      clearTimeout(timer);
      console.error("Stream error:", e.message);
      resolve({ totalText, chunks, vfsUpdates, done });
    });
  });
}

async function main() {
  let allPassed = true;

  // ─────────────────────────────────────────────
  console.log("\n=== [1] Login ===");
  let login = await request("POST", "/api/auth/login", { identifier: "test3@flowmind.com", password: "password1234" });
  if (![200, 201].includes(login.status)) { 
      console.log("Login failed, trying to register...");
      const reg = await request("POST", "/api/auth/register", { identifier: "test3@flowmind.com", password: "password1234", displayName: "Test User 3" });
      console.log(`Register status: ${reg.status}, body: ${reg.body}`);
      login = await request("POST", "/api/auth/login", { identifier: "test3@flowmind.com", password: "password1234" });
      if (![200, 201].includes(login.status)) {
         console.error("LOGIN FAILED AGAIN"); process.exit(1); 
      }
  }
  console.log(`Status: ${login.status}, Body: ${login.body.substring(0, 200)}`);
  console.log(`Session cookie: ${sessionCookie.substring(0, 80)}...`);

  // ─────────────────────────────────────────────
  console.log("\n=== [2] Session check ===");
  const sess = await request("GET", "/api/session");
  console.log(`Status: ${sess.status}, Body: ${sess.body.substring(0, 200)}`);
  if (sess.status !== 200) { console.error("SESSION CHECK FAILED"); allPassed = false; }

  // ─────────────────────────────────────────────
  console.log("\n=== [3] TRANSLATION TEST ===");
  const tq = encodeURIComponent("请帮我翻译下面这段专利说明书：本发明涉及一种基于参照物位置定位图片中目标地理位置的方法，主要步骤包括：获取参照物坐标信息，计算目标相对位置关系，确定目标地理坐标。本方法具有定位精度高的优点。");
  const tResult = await streamSSE(`/api/v1/legal/stream?q=${tq}`, "Translation");
  console.log(`\nTranslation result: ${tResult.chunks} chunks, ${tResult.totalText.length} chars`);
  console.log(`Sample: ${tResult.totalText.substring(0, 300)}`);
  if (tResult.chunks === 0 && tResult.vfsUpdates.length === 0) {
    console.error("❌ TRANSLATION TEST FAILED - No output produced");
    allPassed = false;
  } else {
    console.log("✅ Translation test PASSED");
  }

  // ─────────────────────────────────────────────
  console.log("\n=== [4] PATENT OA ANALYSIS TEST ===");
  const oaq = encodeURIComponent("审查意见引用了对比文件 EP.1000000.A1（欧洲专利局公开的一份专利）。请使用你的工具 fetch_prior_art 获取这篇对比文件的详情，然后提取它的主要权利要求并概述其核心技术方案，最后看看它是否有任何可能与图像地理定位方法相似的地方。");
  const oaResult = await streamSSE(`/api/v1/legal/stream?q=${oaq}`, "OA Analysis", 120000);
  console.log(`\nOA result: ${oaResult.chunks} chunks, ${oaResult.totalText.length} chars`);
  console.log(`Sample: ${oaResult.totalText.substring(0, 400)}`);
  if (oaResult.chunks === 0 && oaResult.vfsUpdates.length === 0) {
    console.error("❌ OA ANALYSIS TEST FAILED - No output produced");
    allPassed = false;
  } else {
    console.log("✅ Patent OA Analysis test PASSED");
  }

  // ─────────────────────────────────────────────
  if (allPassed) {
    console.log("\n\n🎉 ALL E2E TESTS PASSED - Ready for deployment!");
    process.exit(0);
  } else {
    console.error("\n\n❌ SOME TESTS FAILED");
    process.exit(1);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
