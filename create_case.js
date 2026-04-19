
const fs = require("fs");
const API_ROOT = "http://127.0.0.1:4300/api/v1";
let COOKIE = "";

async function run() {
    let res = await fetch(`http://127.0.0.1:4300/api/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: "admin@flowmind.love", password: "admin1234" })
    });
    COOKIE = res.headers.get("set-cookie").split(";")[0];
    
    let res2 = await fetch(`${API_ROOT}/cases`, {
        method: "POST", headers: { "Content-Type": "application/json", "Cookie": COOKIE },
        body: JSON.stringify({ id: "rag-test-1612147", title: "Test Case OA4" })
    });
    console.log("Create Case Response:", await res2.text());
}
run().catch(console.error);

