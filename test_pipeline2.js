
const fs = require("fs");
const path = require("path");

const API_BASE = "http://127.0.0.1:4300/api/v1";
const API_ROOT = "http://127.0.0.1:4300/api";
const CASE_ID = "case_516c3732c0e5480eb07d3dd34d471fbc";
let COOKIE = "";

const FILES = [
    { raw: "D:/FLOWMIND/1612147  OA4意见陈述书V1.doc", name: "OA4意见陈述书V1.doc" },
    { raw: "D:/FLOWMIND/1612147 OA4权利要求替换页V1.doc", name: "OA4权利要求替换页V1.doc" },
    { raw: "D:/FLOWMIND/1612147 第一次审查意见通知书对比文件1.PDF", name: "CN101655369A.pdf" },
    { raw: "D:/FLOWMIND/1612147 第一次审查意见通知书对比文件2.PDF", name: "CN104655125A.pdf" }
];

async function runTests() {
    let res = await fetch(`${API_ROOT}/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: "admin@flowmind.love", password: "admin1234" })
    });
    let c = res.headers.get("set-cookie");
    if(!c) throw new Error("Login failed");
    COOKIE = c.split(";")[0];
    
    console.log("\\n--- Step 1: Uploading 4 PDFs/Docs ---");
    for (let f of FILES) {
        if (!fs.existsSync(f.raw)) {
            console.log("Not found:", f.raw);
            continue;
        }
        console.log(`Uploading ${f.name}...`);
        let docData = fs.readFileSync(f.raw, "base64");
        
        let res2 = await fetch(`${API_BASE}/cases/${CASE_ID}/documents`, {
            method: "POST", headers: { "Content-Type": "application/json", "Cookie": COOKIE },
            body: JSON.stringify({ filename: f.name, base64Content: docData, intent: "vectorize" })
        });
        if (!res2.ok) {
            console.error("-> Failed to upload", f.name, ":", await res2.text());
        } else {
            let result = await res2.json();
            console.log(`-> Uploaded ${f.name} DOC_ID:`, result.id || result);
        }
    }
}

runTests().catch(console.error);

