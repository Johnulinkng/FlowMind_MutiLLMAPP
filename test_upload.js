const fs = require('fs');

async function testUpload() {
    try {
        console.log("Creating dummy OA file...");
        const demoContent = "审查意见通知书\n\n一、 新颖性问题\n对比文件1公开了本申请权利要求1的技术方案，因此权利要求1不具备新颖性。\n\n二、 创造性问题\n权利要求2在权利要求1的基础上增加了特征X，但特征X是本领域的公知常识，所以不具备创造性。";
        fs.writeFileSync("test_oa.txt", demoContent);

        const base64Content = Buffer.from(demoContent).toString('base64');
        
        console.log("Sending POST request to upload documents endpoint...");
        const res = await fetch("http://localhost:4300/api/v1/cases/temp_123/documents", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                // Provide a mock session cookie if needed, but we can hit the endpoint if auth is disabled for temp or wait, is auth required?
                // Let's check auth rules first. Wait, AuthService requires auth! We need a valid JWT or bypass it for local testing.
            },
            body: JSON.stringify({
                filename: "test_oa.txt",
                base64Content: base64Content
            })
        });

        if (!res.ok) {
            console.error("Upload failed:", res.status, await res.text());
        } else {
            const data = await res.json();
            console.log("Upload success! ID:", data.id);
            // wait a few seconds and see if processing finishes
            await new Promise(r => setTimeout(r, 4000));
            // Check mongo or output if it got extracted
        }
    } catch(e) {
        console.error("Test execution error:", e);
    }
}

testUpload();
