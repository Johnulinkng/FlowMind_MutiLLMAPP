const fs = require('fs');
const path = require('path');
const http = require('http');

const SERVER_HOST = 'localhost';
const SERVER_PORT = 4300;

async function postJson(urlPath, body, headers = {}) {
    return new Promise((resolve, reject) => {
        const dataStr = JSON.stringify(body);
        const req = http.request({
            hostname: SERVER_HOST,
            port: SERVER_PORT,
            path: urlPath,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(dataStr),
                ...headers
            }
        }, (res) => {
            let resData = '';
            res.on('data', chunk => { resData += chunk; });
            res.on('end', () => {
                resolve({
                    statusCode: res.statusCode,
                    headers: res.headers,
                    body: resData
                });
            });
        });

        req.on('error', reject);
        req.write(dataStr);
        req.end();
    });
}

function parseCookie(setCookieHeaders) {
    if (!setCookieHeaders) return '';
    for (const header of setCookieHeaders) {
        if (header.startsWith('fm_session_v2=')) {
            return header.split(';')[0];
        }
    }
    return '';
}

function runOaStream(caseId, sessionId, promptText, cookie) {
    return new Promise((resolve, reject) => {
        const query = encodeURIComponent(promptText);
        const path = `/api/v1/legal/stream?q=${query}&caseId=${caseId}&sessionId=${sessionId}`;
        
        const streamReq = http.request({
            hostname: SERVER_HOST,
            port: SERVER_PORT,
            path: path,
            method: 'GET',
            headers: {
                'Accept': 'text/event-stream',
                'Cookie': cookie
            }
        }, (res) => {
            console.log(`Stream connected! Status: ${res.statusCode}`);
            let buffer = '';
            let replyText = '';
            let vfsUpdates = [];
            let canvasIntents = [];

            res.on('data', (chunk) => {
                buffer += chunk.toString();
                const lines = buffer.split('\n\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                    const cleanLine = line.replace(/^data:\s*/, '').trim();
                    if (!cleanLine) continue;
                    try {
                        const event = JSON.parse(cleanLine);
                        if (event.type === 'processing_stage') {
                            console.log(`[Stage] ${event.data.stage} -> ${event.data.status}`);
                        } else if (event.type === 'agent_status') {
                            console.log(`[Agent] ${event.data.agent}: ${event.data.status} - ${event.data.message || ''}`);
                        } else if (event.type === 'reply_chunk') {
                            replyText += event.data.text;
                            process.stdout.write(event.data.text);
                        } else if (event.type === 'canvas_intent') {
                            console.log(`\n\n[Canvas Intent] type=${event.data.intent}`);
                            canvasIntents.push(event.data.intent);
                        } else if (event.type === 'vfs_update') {
                            console.log(`\n\n[VFS Update] path=${event.data.path}, content_bytes=${event.data.content ? Buffer.byteLength(event.data.content) : 0}`);
                            vfsUpdates.push(event.data);
                        } else if (event.type === 'done') {
                            console.log('\n\n[Done] Stream completed successfully!');
                            resolve({ replyText, vfsUpdates, canvasIntents });
                        } else if (event.type === 'error') {
                            console.error('[Error Event]', event);
                        }
                    } catch (e) {
                        // Ignore incomplete/non-JSON chunks
                    }
                }
            });

            res.on('end', () => {
                resolve({ replyText, vfsUpdates, canvasIntents });
            });
        });

        streamReq.on('error', reject);
        streamReq.end();
    });
}

async function main() {
    console.log('1. Logging in as admin...');
    const loginRes = await postJson('/api/auth/login', {
        identifier: 'admin@flowmind.love',
        password: 'admin123'
    });

    if (loginRes.statusCode !== 201 && loginRes.statusCode !== 200) {
        console.error('Login failed:', loginRes.statusCode, loginRes.body);
        return;
    }

    const cookie = parseCookie(loginRes.headers['set-cookie']);
    if (!cookie) {
        console.error('Failed to parse fm_session_v2 cookie from headers:', loginRes.headers['set-cookie']);
        return;
    }
    console.log('Login successful! Session cookie obtained:', cookie.slice(0, 30) + '...');

    console.log('2. Creating Case...');
    const createCaseRes = await postJson('/api/v1/cases', {
        title: 'OA E2E Verification Case'
    }, { Cookie: cookie });
    if (createCaseRes.statusCode !== 201 && createCaseRes.statusCode !== 200) {
        console.error('Create case failed:', createCaseRes.statusCode, createCaseRes.body);
        return;
    }
    const caseObj = JSON.parse(createCaseRes.body);
    const caseId = caseObj.id;
    console.log(`Case created: ${caseId}`);

    console.log('3. Creating Session...');
    const createSessionRes = await postJson(`/api/v1/cases/${caseId}/sessions`, {
        title: 'OA E2E Verification Session'
    }, { Cookie: cookie });
    if (createSessionRes.statusCode !== 201 && createSessionRes.statusCode !== 200) {
        console.error('Create session failed:', createSessionRes.statusCode, createSessionRes.body);
        return;
    }
    const sessionObj = JSON.parse(createSessionRes.body);
    const sessionId = sessionObj.id;
    console.log(`Session created: ${sessionId}`);

    const pdfPath = '/app/uploads/对比文件3.pdf'; 
    const targetPath = fs.existsSync(pdfPath) ? pdfPath : '/tmp/对比文件3.pdf';
    console.log(`4. Reading file: ${targetPath}`);
    const pdfBase64 = fs.readFileSync(targetPath).toString('base64');

    console.log(`5. Uploading document to case ${caseId}...`);
    const uploadRes = await postJson(`/api/v1/cases/${caseId}/documents`, {
        filename: '审查意见通知书.pdf',
        base64Content: pdfBase64,
        intent: 'agent_read'
    }, { Cookie: cookie });

    if (uploadRes.statusCode !== 201 && uploadRes.statusCode !== 200) {
        console.error('Upload failed:', uploadRes.statusCode, uploadRes.body);
        return;
    }
    const uploadBody = JSON.parse(uploadRes.body);
    const docId = uploadBody.id;
    console.log(`Upload successful! docId=${docId}`);

    console.log('\n6. Starting Stage 1 (OA Strategy recommendation)...');
    const userPrompt = `帮我分析一下这个审查意见通知书，并给出答复策略建议。
    
【审查意见通知书驳回理由】：
本申请独权1相对于对比文件1（D1: CN 105841687 A）不具备创造性。
审查员指出：D1已经公开了步骤A、步骤B、步骤C。本申请独权1与D1的区别仅在于本申请在步骤C中使用了“主动发光路标”，而D1使用的是“被动反光路标”。审查员认为“主动发光”属于本领域技术人员为了提高低光照环境下的识别率而极易想到的公知常识。

【本申请技术方案】：
我们的发明要解决在完全无光/黑暗环境下的机器人高精度定位问题，通过主动发光路标定时闪烁并携带特定的二进制编码频率，从而在夜间实现超长距离识别。而D1仅能用于有外界光源的白天场景。

请基于上述对比分析和驳回理由，给出可行的答复策略和建议。
请务必在你的回复末尾输出 \`\`\`json:oa_options 代码块，包含纯争辩 (id: argue_only) 和修改权利要求 (id: argue_amend) 选项，以便我能够选择答复路线。

已附对比文件：
storage://${caseId}/${docId}`;

    const stage1Result = await runOaStream(caseId, sessionId, userPrompt, cookie);
    console.log('\nStage 1 complete.');

    // Now look for json:oa_options block
    const match = stage1Result.replyText.match(/```json:oa_options\s*([\s\S]*?)\s*```/);
    if (!match) {
        console.error('ERROR: Could not find json:oa_options block in assistant reply!');
        process.exit(1);
    }

    let parsedOptions;
    try {
        parsedOptions = JSON.parse(match[1]);
    } catch (e) {
        console.error('Failed to parse json:oa_options JSON content:', e);
        console.log('Raw content:', match[1]);
        process.exit(1);
    }

    console.log('\n--- Parsed Options ---');
    console.log(JSON.stringify(parsedOptions, null, 2));

    const selectedOption = parsedOptions.options[0];
    if (!selectedOption) {
        console.error('No options returned in JSON block!');
        process.exit(1);
    }
    console.log(`Selecting Option: ${selectedOption.label} (ID: ${selectedOption.id})`);

    const followUpPrompt = [
        "我确认采用下面这条 OA 策略，请开始正式起草。",
        "",
        "```json:oa_selected_option",
        JSON.stringify({ question: parsedOptions.question, selectedOption }, null, 2),
        "```",
        "",
        selectedOption.prompt,
    ].join("\n");

    console.log('\n7. Starting Stage 2 (Drafting OA reply)...');
    const stage2Result = await runOaStream(caseId, sessionId, followUpPrompt, cookie);
    console.log('\nStage 2 complete.');

    console.log('--- Stage 2 VFS Updates ---');
    console.log(JSON.stringify(stage2Result.vfsUpdates.map(u => u.path), null, 2));

    console.log('--- Stage 2 Canvas Intents ---');
    console.log(JSON.stringify(stage2Result.canvasIntents, null, 2));

    console.log('All E2E flow steps completed successfully!');
    process.exit(0);
}

main().catch(console.error);
