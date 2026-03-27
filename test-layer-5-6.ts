import fs from "node:fs/promises";
import * as xlsx from "xlsx";

const BASE_URL = "http://47.237.194.136/api/v1";

async function runTest() {
    console.log("=== Starting End-to-End Verification for Layers 5 & 6 ===");

    // 1. Generate an Excel file to test terminology upload
    const wb = xlsx.utils.book_new();
    const ws = xlsx.utils.aoa_to_sheet([
        ["zh", "en", "domain"],
        ["实施例", "Embodiment", "general"],
        ["说明书", "Description", "general"]
    ]);
    xlsx.utils.book_append_sheet(wb, ws, "Sheet1");
    const excelBuffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    const base64Excel = excelBuffer.toString("base64");

    // 2. We need an authenticated session. Try logging in with the default admin if it exists
    console.log("[1] Logging in...");
    let authCookies = "";
    try {
        const loginRes = await fetch(`${BASE_URL}/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier: "admin@flowmind.local", password: "adminpassword" })
        });
        
        if (!loginRes.ok) {
            console.log("Login failed, attempting register...");
            const regRes = await fetch(`${BASE_URL}/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ displayName: "Admin", identifier: "admin@flowmind.local", password: "adminpassword", orgId: "system" })
            });
            if (regRes.ok) {
                const retryLogin = await fetch(`${BASE_URL}/auth/login`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ identifier: "admin@flowmind.local", password: "adminpassword" })
                });
                authCookies = retryLogin.headers.get("set-cookie") || "";
            } else {
                return console.error("Could not auth. Cannot test.");
            }
        } else {
            authCookies = loginRes.headers.get("set-cookie") || "";
        }
    } catch(err) {
        console.error("Network or Auth failed:", err);
        return;
    }

    if (!authCookies) return console.error("No auth cookie received.");
    const cookieHeader = authCookies.split(';')[0]; // simple parsing

    // 3. Test Terminology Import (Layer 6)
    console.log("[2] Importing Terminology...");
    try {
        const termRes = await fetch(`${BASE_URL}/terminology/import`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Cookie": cookieHeader },
            body: JSON.stringify({ base64Content: base64Excel })
        });
        console.log("Terminology import response:", await termRes.text());
    } catch(err) {
        console.error("Terminology import error:", err);
    }

    // 4. Test Terminology Fetch
    console.log("[3] Fetching Terminology...");
    try {
        const fetchRes = await fetch(`${BASE_URL}/terminology`, {
            headers: { "Cookie": cookieHeader }
        });
        console.log("Terminology list response:", await fetchRes.text());
    } catch(err) {
        console.error("Terminology list error", err);
    }
}

runTest().then(() => console.log("Done"));
