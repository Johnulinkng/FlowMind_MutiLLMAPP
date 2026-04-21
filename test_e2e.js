
const fs = require("fs");

const API_BASE = "http://47.237.194.136:4300/api/v1";
const FILE_1 = "D:/FLOWMIND/1612147 OA4权利要求替换页V1.doc"; 
const FILE_2 = "D:/FLOWMIND/1612147  OA4答复意见归纳.docx";

async function testUploadAndDeduplicate() {
    console.log("==> Test 1: Deduplication stringency");
    const docData1 = fs.readFileSync(FILE_1, "base64");
    
    // Upload 1
    const res1 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA4_Claims.doc", base64: docData1, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    const data1 = await res1.json();
    console.log("Upload 1 Result:", data1.id);
    
    // Upload 2 (same file)
    const res2 = await fetch(`${API_BASE}/cases/test-case-1/documents/base64`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "OA4_Claims.doc", base64: docData1, lawyerId: "lawyer-1", intent: "vectorize" })
    });
    const data2 = await res2.json();
    console.log("Upload 2 Result:", data2.id);

    if (data1.id !== data2.id) {
         console.warn("WARNING: Deduplication failed! Different IDs for same file.");
    } else {
         console.log("SUCCESS: Deduplication works! Both returned DOC_ID:", data1.id);
    }
}

testUploadAndDeduplicate().catch(console.error);

