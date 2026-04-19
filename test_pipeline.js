
const fs = require("fs");
const path = require("path");

const API_BASE = "http://127.0.0.1:4300/api/v1";
const API_ROOT = "http://127.0.0.1:4300/api";
const CASE_ID = "case_516c3732c0e5480eb07d3dd34d471fbc";
let COOKIE = "";

const dirFiles = fs.readdirSync("D:/FLOWMIND/");

const FILES = [
    { raw: "D:/FLOWMIND/" + dirFiles.find(f => f.includes("V1.doc") && !f.includes("OA4权利要求")), name: "OA4意见陈述书V1.doc" },
    { raw: "D:/FLOWMIND/" + dirFiles.find(f => f.includes("V1.doc") && f.includes("OA4权利要求")), name: "OA4权利要求替换页V1.doc" },
    { raw: "D:/FLOWMIND/" + dirFiles.find(f => f.includes("1.PDF") && f.includes("1612147")), name: "CN101655369A.pdf" },
    { raw: "D:/FLOWMIND/" + dirFiles.find(f => f.includes("2.PDF") && f.includes("1612147")), name: "CN104655125A.pdf" }
];

async function login() {
    let res = await fetch(`${API_ROOT}/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: "admin@flowmind.love", password: "admin1234" })
    });
    let c = res.headers.get("set-cookie");
    if(c) {
        COOKIE = c.split(";")[0];
        console.log("Logged in! Cookie:", COOKIE);
    } else {
        console.log("Login failed or no cookie:", await res.text());
        throw new Error("Login failed");
    }
}

async function uploadFile(filePathObj) {
    if (!filePathObj || !filePathObj.raw || !fs.existsSync(filePathObj.raw)) {
         return null;
    }
    console.log(`Uploading ${filePathObj.name}...`);
    let docData = fs.readFileSync(filePathObj.raw, "base64");
    
    try {
        let res = await fetch(`${API_BASE}/cases/${CASE_ID}/documents`, {
            method: "POST", headers: { "Content-Type": "application/json", "Cookie": COOKIE },
            body: JSON.stringify({ filename: filePathObj.name, base64Content: docData, intent: "vectorize" })
        });
        if (!res.ok) throw new Error("Upload Failed: " + await res.text());
        let result = await res.json();
        console.log(`-> Uploaded ${filePathObj.name} DOC_ID:`, result.id || result);
        return result;
    } catch(e) {
        console.error("-> Failed to upload", filePathObj.name, ":", e.message);
    }
}

async function runTests() {
    await login();
    console.log("\\n--- Step 1: Uploading 4 PDFs/Docs ---");
    for (let f of FILES) {
        await uploadFile(f);
    }
}

runTests().catch(console.error);

