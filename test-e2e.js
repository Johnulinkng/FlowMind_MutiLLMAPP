const fs = require("fs");
const path = require("path");

const BASE_URL = "https://www.flowmind.love";
const PHONE = "13800000000";
const PASSWORD = "admin123";

// 配置你想测试的文件路径
const TEST_FILES = [
  path.join(__dirname, "申请公开.pdf"),
  path.join(__dirname, "对比文件3.pdf"),
  path.join(__dirname, "2016111495806-第三次审查意见通知书.PDF"),
  path.join(__dirname, "1612147  OA3意见陈述书.doc")
];

const QUERY = `帮我根据提供的审查意见通知书和对比文件，分析后直接采用“缩限修改+争辩”的策略路线，立即调用 draft_oa_reply 工具为我撰写完整的答复意见陈述书和修改对照表，不需要让我再确认策略。`;

async function main() {
  console.log("1. 登录中...");
  const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: PHONE, password: PASSWORD }),
  });
  
  if (!loginRes.ok) {
    throw new Error(`登录失败: ${await loginRes.text()}`);
  }
  
  const rawCookie = loginRes.headers.get("set-cookie");
  if (!rawCookie) {
    throw new Error("未能获取 Cookie");
  }
  
  // 提取 session cookie
  const cookie = rawCookie.split(";")[0];
  console.log("✅ 登录成功");

  console.log("\n2. 创建新案件...");
  const caseRes = await fetch(`${BASE_URL}/api/v1/cases`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Cookie": cookie },
    body: JSON.stringify({ title: "后端 E2E 自动化测试" }),
  });
  
  const caseData = await caseRes.json();
  const caseId = caseData.id;
  console.log(`✅ 案件创建成功: ${caseId}`);

  let documentQueryPart = "";
  if (TEST_FILES.length > 0) {
    console.log(`\n3. 正在上传 ${TEST_FILES.length} 个文件...`);
    for (const filePath of TEST_FILES) {
      if (!fs.existsSync(filePath)) {
        console.warn(`⚠️ 文件不存在，跳过: ${filePath}`);
        continue;
      }
      const filename = path.basename(filePath);
      const base64Content = fs.readFileSync(filePath, { encoding: "base64" });
      
      const uploadRes = await fetch(`${BASE_URL}/api/v1/cases/${caseId}/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Cookie": cookie },
        body: JSON.stringify({ filename, base64Content, intent: "agent_read" }),
      });
      const uploadData = await uploadRes.json();
      if (!uploadData.id) {
         console.error("上传响应异常:", uploadData);
         throw new Error("上传失败");
      }
      console.log(`  - 上传成功: ${filename} -> ${uploadData.id}`);
      documentQueryPart += `\n[附加文档]: storage://${caseId}/${uploadData.id}`;
    }
  } else {
    console.log("\n3. 没有配置文件，跳过上传步骤。");
  }

  const finalQuery = QUERY + (documentQueryPart ? `\n\n${documentQueryPart}` : "");
  const url = `${BASE_URL}/api/v1/legal/stream?q=${encodeURIComponent(finalQuery)}&caseId=${caseId}`;
  
  console.log("\n4. 发起 Agent 推理流...");
  // console.log("Query:", finalQuery); // 可以关闭避免打印过长

  const streamRes = await fetch(url, {
    method: "GET",
    headers: { "Cookie": cookie },
  });

  if (!streamRes.ok || !streamRes.body) {
    throw new Error(`推理请求失败: ${streamRes.status} ${await streamRes.text()}`);
  }

  console.log("✅ SSE 流已连接，开始接收事件...");
  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  
  let buffer = "";
  let finalCanvasArtifacts = {};
  
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    
    buffer += decoder.decode(value, { stream: true });
    
    let parts = buffer.split("\n\n");
    buffer = parts.pop() || ""; // 最后一个可能不完整
    
    for (const part of parts) {
      if (!part.startsWith("data: ")) continue;
      
      const rawData = part.substring(6).trim();
      if (!rawData) continue;
      
      try {
        const event = JSON.parse(rawData);
        
        if (event.type === "agent_status") {
          console.log(`[Status] ${event.data.status}: ${event.data.message || ""}`);
        } else if (event.type === "reply_chunk") {
          process.stdout.write(event.data.text || "");
        } else if (event.type === "vfs_update") {
          if (event.data.path && event.data.path.includes(".json") || event.data.path.includes(".txt")) {
            console.log(`\n[VFS Update] 收到画布文档更新: ${event.data.path}`);
            finalCanvasArtifacts[event.data.path] = event.data.content;
          }
        } else if (event.type === "done") {
          console.log("\n✅ 推理流结束");
        } else if (event.type === "error") {
          console.error("\n❌ 推理流错误:", event.data);
        }
      } catch (err) {
        // 心跳或其他非JSON信息
      }
    }
  }
  
  console.log("\n===============================================");
  console.log("                 最终画布输出结果                ");
  console.log("===============================================\n");
  
  if (finalCanvasArtifacts["canvas_artifacts.json"]) {
    try {
      const artifacts = JSON.parse(finalCanvasArtifacts["canvas_artifacts.json"]);
      artifacts.forEach((artifact, i) => {
        console.log(`\n--- 文档 ${i+1}: ${artifact.title} (${artifact.kind}) ---`);
        console.log(artifact.content);
      });
      
      // 可以把结果写到文件中方便查看
      fs.writeFileSync(path.join(__dirname, "test-output.md"), artifacts.map(a => `## ${a.title}\n\n${a.content}`).join("\n\n---\n\n"));
      console.log(`\n💡 结果已保存至 test-output.md`);
      
    } catch(e) {
      console.log("解析 canvas_artifacts.json 失败:", e.message);
      console.log("原始内容:\n", finalCanvasArtifacts["canvas_artifacts.json"]);
    }
  } else {
    console.log("未收到 canvas_artifacts.json");
    console.log(finalCanvasArtifacts);
  }
}

main().catch(console.error);
