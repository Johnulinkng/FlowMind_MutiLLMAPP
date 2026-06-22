const fs = require('fs');
const path = require('path');
const assert = require('assert');


const BASE_URL = process.env.BASE_URL || 'http://47.237.195.61:4300';
const TEST_USER = { identifier: 'admin@flowmind.love', password: 'admin123' };

async function consumeStream(url, cookieHeader) {
  const response = await fetch(url, { headers: { 'Cookie': cookieHeader } });
  if (!response.ok) {
    throw new Error(`Stream request failed with status ${response.status}: ${await response.text()}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let streamBuffer = '';
  let fullReply = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    streamBuffer += decoder.decode(value, { stream: true });
    const lines = streamBuffer.split('\n');
    streamBuffer = lines.pop();

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const rawJson = line.slice(6).trim();
        if (!rawJson) continue;
        try {
          const event = JSON.parse(rawJson);
          if (event.type === 'reply_chunk') {
            const chunk = event.data.text || '';
            fullReply += chunk;
            process.stdout.write(chunk);
          } else if (event.type === 'processing_stage') {
            console.log(`\n[Stage] ${event.data.stage} status=${event.data.status}`);
          } else if (event.type === 'agent_status') {
            console.log(`\n[Status] ${event.data.agent}: ${event.data.status} - ${event.data.message || ''}`);
          }
        } catch (e) {
          // ignore parsing error
        }
      }
    }
  }
  console.log('\n🏁 SSE stream completed.');
  return fullReply;
}

async function pollVfsFiles(sessionId, cookieHeader, maxWaitMs = 180000) {
  console.log('\n⏳ Polling for session message VFS files...');
  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitMs) {
    await new Promise(resolve => setTimeout(resolve, 5000));

    const msgRes = await fetch(`${BASE_URL}/api/v1/sessions/${sessionId}/messages`, {
      headers: { 'Cookie': cookieHeader }
    });
    if (!msgRes.ok) {
      console.log(`[Poll] Failed to fetch messages, status=${msgRes.status}`);
      continue;
    }

    const messages = await msgRes.json();
    // Get the latest assistant message containing metadata
    const assistantMsg = [...messages].reverse().find(m => m.role === 'assistant' && m.content.includes('__VFS_FILES__:'));
    if (!assistantMsg) {
      console.log('[Poll] No assistant message with VFS files yet');
      continue;
    }

    const lines = assistantMsg.content.split('\n');
    const vfsLine = lines.find(l => l.startsWith('__VFS_FILES__:'));
    if (!vfsLine) continue;

    try {
      const base64Vfs = vfsLine.slice('__VFS_FILES__:'.length).trim();
      const vfsJson = JSON.parse(Buffer.from(base64Vfs, 'base64').toString('utf8'));
      return vfsJson;
    } catch (err) {
      console.log('[Poll] Error parsing VFS JSON:', err.message);
    }
  }
  throw new Error('Timeout waiting for VFS files in session messages.');
}

async function runMultiTurnOaTest() {
  console.log('🚀 Starting Multi-Turn Patent OA Integration Test against:', BASE_URL);

  // 1. Login
  console.log('🔑 Logging in as:', TEST_USER.identifier);
  const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(TEST_USER)
  });

  if (!loginRes.ok) {
    throw new Error(`Login failed: ${loginRes.status} ${await loginRes.text()}`);
  }

  const setCookieHeaders = loginRes.headers.getSetCookie();
  const sessionCookie = setCookieHeaders.find(c => c.startsWith('fm_session_v2='));
  if (!sessionCookie) {
    throw new Error('Failed to find fm_session_v2 cookie');
  }
  const cookieHeader = sessionCookie.split(';')[0];
  console.log('✅ Logged in successfully.');

  // 2. Create case
  console.log('📦 Creating case...');
  const caseRes = await fetch(`${BASE_URL}/api/v1/cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': cookieHeader },
    body: JSON.stringify({ title: `Multi-Turn OA Test Case ${Date.now()}` })
  });
  if (!caseRes.ok) throw new Error(`Create case failed: ${await caseRes.text()}`);
  const caseData = await caseRes.json();
  const caseId = caseData.id;
  console.log('✅ Created case:', caseId);

  // 3. Create session
  console.log('💬 Creating session...');
  const sessionRes = await fetch(`${BASE_URL}/api/v1/cases/${caseId}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': cookieHeader },
    body: JSON.stringify({ title: `Multi-Turn OA Session` })
  });
  if (!sessionRes.ok) throw new Error(`Create session failed: ${await sessionRes.text()}`);
  const sessionData = await sessionRes.json();
  const sessionId = sessionData.id;
  console.log('✅ Created session:', sessionId);

  // 4. Upload files
  const isDocker = process.platform === 'linux';
  const baseDir = isDocker ? '/workspace' : 'd:/FLOWMIND';
  const filesToUpload = [
    { name: '2016111495806-第三次审查意见通知书.PDF', path: `${baseDir}/2016111495806-第三次审查意见通知书.PDF` },
    { name: '对比文件1.pdf', path: `${baseDir}/对比文件1.pdf` },
    { name: '申请公开.pdf', path: `${baseDir}/申请公开.pdf` }
  ];

  const docIds = [];
  for (const fileInfo of filesToUpload) {
    console.log(`📤 Uploading file: ${fileInfo.name} from ${fileInfo.path}...`);
    if (!fs.existsSync(fileInfo.path)) {
      throw new Error(`Test file not found: ${fileInfo.path}`);
    }
    const fileBuffer = fs.readFileSync(fileInfo.path);
    const base64Content = fileBuffer.toString('base64');

    const uploadRes = await fetch(`${BASE_URL}/api/v1/cases/${caseId}/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': cookieHeader },
      body: JSON.stringify({
        filename: fileInfo.name,
        base64Content,
        intent: 'agent_read'
      })
    });

    if (!uploadRes.ok) throw new Error(`Upload failed for ${fileInfo.name}: ${await uploadRes.text()}`);
    const uploadResult = await uploadRes.json();
    docIds.push(uploadResult.id);
    console.log(`✅ Uploaded ${fileInfo.name} -> ID: ${uploadResult.id}`);
  }

  // ─── Turn 1: Upload OA PDF → Request Strategy ───
  console.log('\n--- TURN 1: Requesting OA Strategies ---');
  const attachmentUris = docIds.map(docId => `storage://${caseId}/${docId}`);
  const turn1Query = `请分析这份专利 OA 审查意见通知书，先给我可选的答复策略卡片，不要直接生成正式答复文件。\n\n[Attached documents]:\n` + attachmentUris.map(uri => `- ${uri}`).join('\n');

  console.log(`Sending query:\n${turn1Query}\n`);
  const streamUrl1 = `${BASE_URL}/api/v1/legal/stream?q=${encodeURIComponent(turn1Query)}&sessionId=${sessionId}`;
  const turn1Reply = await consumeStream(streamUrl1, cookieHeader);

  assert.ok(turn1Reply.includes('propose_oa_strategies') || turn1Reply.includes('策略') || turn1Reply.includes('选项'), 'Turn 1 reply should suggest strategies');
  console.log('✅ Turn 1 completed. Strategies received.');

  // ─── Turn 2: Do not upload again → Request Draft ───
  console.log('\n--- TURN 2: Requesting OA Draft (without re-uploading) ---');
  const turn2Query = '请采用可选策略第一项，生成正式答复文件（意见陈述书和权利要求修改书）。';
  console.log(`Sending query:\n${turn2Query}\n`);
  const streamUrl2 = `${BASE_URL}/api/v1/legal/stream?q=${encodeURIComponent(turn2Query)}&sessionId=${sessionId}`;
  await consumeStream(streamUrl2, cookieHeader);

  // Poll VFS files to check draft is generated
  const vfsFilesTurn2 = await pollVfsFiles(sessionId, cookieHeader);
  assert.ok(vfsFilesTurn2['opinion_response.txt'], 'opinion_response.txt should exist in VFS after Turn 2');
  console.log('opinion_response.txt size:', vfsFilesTurn2['opinion_response.txt'].length);
  console.log('✅ Turn 2 completed. Draft generated successfully without losing files.');

  // ─── Turn 3: Send revision request → Incremental Mode ───
  console.log('\n--- TURN 3: Sending Revision Request (incremental mode) ---');
  const turn3Query = '修改意见陈述书的结论部分，强调我们非常有创造性，不需要修改权利要求。';
  console.log(`Sending query:\n${turn3Query}\n`);
  const streamUrl3 = `${BASE_URL}/api/v1/legal/stream?q=${encodeURIComponent(turn3Query)}&sessionId=${sessionId}`;
  await consumeStream(streamUrl3, cookieHeader);

  const vfsFilesTurn3 = await pollVfsFiles(sessionId, cookieHeader);
  assert.ok(vfsFilesTurn3['opinion_response.txt'], 'opinion_response.txt should still exist');
  assert.ok(vfsFilesTurn3['opinion_response.txt'].includes('创造性') || vfsFilesTurn3['opinion_response.txt'].includes('结论'), 'opinion_response.txt should contain incremental modifications');
  
  console.log('🎉 Multi-turn OA smoke test PASSED successfully!');
}

runMultiTurnOaTest().catch(err => {
  console.error('❌ Multi-turn OA smoke test failed:', err);
  process.exit(1);
});
