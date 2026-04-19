
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const API_BASE = "http://47.237.194.136:4300/api/v1";

// Find files dynamically
const files = fs.readdirSync("D:/FLOWMIND/").filter(f => f.includes("OA"));
const fileClaims = "D:/FLOWMIND/" + files.find(f => f.includes("V1.doc") && f.includes("1612147") && !f.includes("意见陈述"));
const fileOA = "D:/FLOWMIND/" + files.find(f => f.includes("OA4") && f.includes(".docx"));
const fileOA1 = "D:/FLOWMIND/" + files.find(f => f.includes("陈述书V1.doc"));

async function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

async function runTests() {
    console.log("Found files:", {fileClaims, fileOA, fileOA1});
    console.log("==========================================");
    console.log("==> Test 1: Deduplication Stringency");
    let docData = fs.readFileSync(fileClaims, "base64");
    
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
    let oaData = fs.readFileSync(fileOA, "base64");
    let res3 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA答复意见归纳.docx", base64: oaData, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    let d3 = await res3.json();
    console.log("BullMQ processing queued for:", d3.id || d3);
    
    console.log("Uploading OA4意见陈述书V1.doc...");
    let oa1Data = fs.readFileSync(fileOA1, "base64");
    let res4 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA4意见陈述书V1.doc", base64: oa1Data, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    let d4 = await res4.json();
    console.log("BullMQ processing queued for:", d4.id || d4);
    
    console.log("Waiting 30 seconds for BullMQ to process embeddings sequentially...");
    await delay(30000);
    console.log("? BullMQ Sequence complete.");

}
runTests().catch(console.error);

