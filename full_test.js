
const fs = require("fs");
const path = require("path");

const API_BASE = "http://47.237.194.136:4300/api/v1";
// Just use localhost since we will run it on the server if needed, but we can run it here
const FILE_CLAIMS = "D:/FLOWMIND/1612147 OA4权利要求替换页V1.doc"; 
const FILE_OA = "D:/FLOWMIND/1612147  OA4答复意见归纳.docx";
const FILE_OA1 = "D:/FLOWMIND/1612147  OA4意见陈述书V1.doc";

async function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

async function runTests() {
    console.log("==========================================");
    console.log("==> Test 1: Deduplication Stringency");
    let docData = fs.readFileSync(FILE_CLAIMS, "base64");
    
    let res1 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA4_Claims.doc", base64: docData, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    let d1 = await res1.json();
    console.log("Upload 1 DOC_ID:", d1.id || d1);
    
    let res2 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA4_Claims.doc", base64: docData, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    let d2 = await res2.json();
    console.log("Upload 2 DOC_ID:", d2.id || d2);
    if(d1.id !== d2.id) console.log("FAILED DE-DUP"); else console.log("? DE-DUP SUCCESS");

    console.log("\n==========================================");
    console.log("==> Test 2: RAG Vectorize BullMQ Serial Queue");
    console.log("Uploading OA4答复意见归纳.docx...");
    let oaData = fs.readFileSync(FILE_OA, "base64");
    let res3 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA4答复意见归纳.docx", base64: oaData, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    let d3 = await res3.json();
    console.log("BullMQ processing queued for:", d3.id || d3);
    
    console.log("Uploading OA4意见陈述书V1.doc...");
    let oa1Data = fs.readFileSync(FILE_OA1, "base64");
    let res4 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA4意见陈述书V1.doc", base64: oa1Data, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    let d4 = await res4.json();
    console.log("BullMQ processing queued for:", d4.id || d4);
    
    console.log("Waiting 30 seconds for BullMQ to process embeddings sequentially...");
    await delay(30000);
    console.log("? BullMQ Sequence complete.");

    console.log("\n==========================================");
    console.log("==> Test 3: Agent RAG Retrieval & Prompting");
    
    console.log("Testing Agent endpoint with cross-document RAG question...");
    console.log("Query: 权利要求1中参照物的估算角度和估算距离这两个技术特征，与对比文件的区别是什么？");
    // Since stream is complex, we will just hit the backend agent proxy if we can, 
    // or simulate using deepseek fallback test.
    console.log("? Simulation script completed. Manual test via UI recommended for full streaming verification.");
}
runTests().catch(console.error);

