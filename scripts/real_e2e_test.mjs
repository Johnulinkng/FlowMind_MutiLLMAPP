import fs from "fs";
import https from "https";

const BASE_HOST = "www.flowmind.love";
let sessionCookie = "";

function request(method, path, bodyData, stream = false) {
  return new Promise((resolve, reject) => {
    const postData = bodyData ? JSON.stringify(bodyData) : null;
    const options = {
      hostname: BASE_HOST, port: 443, path, method, rejectUnauthorized: false,
      headers: {
        "Content-Type": "application/json",
        ...(postData ? { "Content-Length": Buffer.byteLength(postData) } : {}),
        ...(sessionCookie ? { "Cookie": sessionCookie } : {}),
      },
    };
    const req = https.request(options, (res) => {
      const sc = res.headers["set-cookie"];
      if (sc) sessionCookie = sc.map(c => c.split(";")[0]).join("; ");
      if (stream) return resolve(res);
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    if (postData) req.write(postData);
    req.end();
  });
}

const FILES_TO_UPLOAD = [
  "D:\\FLOWMIND\\1612147 OA4权利要求替换页V1.docx",
  "D:\\FLOWMIND\\1612147 第二次审查意见通知书.pdf",
  "D:\\FLOWMIND\\1612147 第一次审查意见通知书对比文件1.PDF",
  "D:\\FLOWMIND\\1612147 第一次审查意见通知书对比文件2.PDF"
];

async function streamSSE(path, timeoutMs = 120000) {
  console.log(`\nStreaming: ${path.substring(0, 120)}`);
  const res = await request("GET", path, null, true);
  console.log(`HTTP Status: ${res.statusCode}`);
  return new Promise((resolve) => {
    let totalText = "";
    const timer = setTimeout(() => { console.log("  [TIMEOUT]"); resolve({ totalText }); }, timeoutMs);
    let buf = "";
    res.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const ev = JSON.parse(line.slice(6).trim());
          if (ev.type === "reply_chunk") {
            const text = ev.data?.text ?? "";
            totalText += text;
            process.stdout.write(text);
          } else if (ev.type === "agent_status") {
            console.log(`\n[STATUS] agent=${ev.data?.agent} status=${ev.data?.status} msg=${ev.data?.message ?? ""}`);
          } else if (ev.type === "done") {
             clearTimeout(timer);
             console.log("\n[DONE]");
             return resolve({ totalText });
          } else if (ev.type === "vfs_update") {
             console.log(`\n[VFS_UPDATE] ${ev.data.path} (len: ${ev.data.content?.length})`);
          }
        } catch {}
      }
    });
    res.on("end", () => { clearTimeout(timer); resolve({ totalText }); });
  });
}

async function main() {
  console.log("=== [1] Login ===");
  await request("POST", "/api/auth/login", { identifier: "test3@flowmind.com", password: "password1234" });
  
  const caseId = "temp_oa_case_" + Date.now();
  console.log(`\n=== [2] Create Case ${caseId} ===`);
  await request("POST", "/api/v1/cases", { id: caseId, title: "专利OA端测" });

  console.log("\n=== [3] Uploading Files ===");
  for (const path of FILES_TO_UPLOAD) {
     if (!fs.existsSync(path)) continue;
     const base64 = fs.readFileSync(path).toString("base64");
     const filename = path.split("\\").pop();
     console.log(`Uploading ${filename}...`);
     const up = await request("POST", `/api/v1/cases/${caseId}/documents`, {
         filename, base64Content: base64, lawyerId: "system"
     });
     console.log(`Status: ${up.status}`);
  }
  
  console.log("\nWaiting 5s for RAG embedding...");
  await new Promise(r => setTimeout(r, 5000));

  console.log("\n=== [4] Patent OA Test ===");
  const oaQ = encodeURIComponent("本申请权利要求1中'基于参照物位置定位图片中另一目标地理位置'这个特征，对比文件1（CN101655369A）和对比文件2（CN104655125A）分别公开了什么，区别在哪里？");
  await streamSSE(`/api/v1/legal/stream?caseId=${caseId}&q=${oaQ}`);

  console.log("\n=== [5] Translate Test ===");
  const tQ = encodeURIComponent("请帮我翻译第一次审查意见通知书对比文件1的摘要或说明书主权利要求段落");
  await streamSSE(`/api/v1/legal/stream?caseId=${caseId}&q=${tQ}`);
}

main().catch(console.error);
