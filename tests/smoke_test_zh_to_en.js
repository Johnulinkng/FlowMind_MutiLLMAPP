const fs = require('fs');
const path = require('path');

const BASE_URL = 'http://localhost:4300';
const TEST_USER = { identifier: 'admin@flowmind.love', password: 'admin123' };

async function runSmokeTest() {
  console.log('🚀 Starting Translation QA Smoke Test (ZH to EN) against:', BASE_URL);

  // 1. Login to get cookie
  console.log('🔑 Logging in as:', TEST_USER.identifier);
  const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(TEST_USER)
  });

  if (!loginRes.ok) {
    throw new Error(`Login failed with status ${loginRes.status}: ${await loginRes.text()}`);
  }

  const loginResult = await loginRes.json();
  if (!loginResult.ok) {
    throw new Error(`Login response was not ok: ${JSON.stringify(loginResult)}`);
  }

  // Parse Cookie from set-cookie headers
  const setCookieHeaders = loginRes.headers.getSetCookie();
  const sessionCookie = setCookieHeaders.find(c => c.startsWith('fm_session_v2='));
  if (!sessionCookie) {
    throw new Error('Failed to find fm_session_v2 cookie in login response');
  }
  const cookieHeader = sessionCookie.split(';')[0];
  console.log('✅ Logged in successfully. Cookie:', cookieHeader);

  // 2. Create a case
  console.log('📦 Creating case...');
  const caseRes = await fetch(`${BASE_URL}/api/v1/cases`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cookie': cookieHeader
    },
    body: JSON.stringify({ title: `Smoke Test Case ZH-EN ${Date.now()}` })
  });

  if (!caseRes.ok) {
    throw new Error(`Failed to create case: ${caseRes.status} ${await caseRes.text()}`);
  }
  const caseData = await caseRes.json();
  const caseId = caseData.id;
  console.log('✅ Created case:', caseId);

  // 3. Create a session in the case
  console.log('💬 Creating session...');
  const sessionRes = await fetch(`${BASE_URL}/api/v1/cases/${caseId}/sessions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cookie': cookieHeader
    },
    body: JSON.stringify({ title: `Smoke Test Session` })
  });

  if (!sessionRes.ok) {
    throw new Error(`Failed to create session: ${sessionRes.status} ${await sessionRes.text()}`);
  }
  const sessionData = await sessionRes.json();
  const sessionId = sessionData.id;
  console.log('✅ Created session:', sessionId);

  // 4. Read test patent content and upload document
  const filePath = path.join(__dirname, 'test_patent_zh.txt');
  console.log('📂 Reading test patent file from:', filePath);
  const content = fs.readFileSync(filePath, 'utf8');
  const base64Content = Buffer.from(content, 'utf8').toString('base64');

  console.log('📤 Uploading test patent...');
  const uploadRes = await fetch(`${BASE_URL}/api/v1/cases/${caseId}/documents`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cookie': cookieHeader
    },
    body: JSON.stringify({
      filename: 'test_patent_zh.txt',
      base64Content
    })
  });

  if (!uploadRes.ok) {
    throw new Error(`Upload failed with status ${uploadRes.status}: ${await uploadRes.text()}`);
  }

  const uploadResult = await uploadRes.json();
  const docId = uploadResult.id;
  if (!docId) {
    throw new Error(`Upload response did not return a document ID: ${JSON.stringify(uploadResult)}`);
  }
  console.log('✅ Uploaded successfully. Document ID:', docId);

  // 5. Trigger Translation stream
  const attachmentUri = `storage://${caseId}/${docId}`;
  const queryText = `请翻译这个文件\n\n[Attached documents]:\n- ${attachmentUri}`;
  console.log('📡 Requesting translation with query:\n', queryText);

  const streamUrl = `${BASE_URL}/api/v1/legal/stream?q=${encodeURIComponent(queryText)}&sessionId=${sessionId}`;
  const streamRes = await fetch(streamUrl, {
    headers: { 'Cookie': cookieHeader }
  });

  if (!streamRes.ok) {
    throw new Error(`Stream request failed with status ${streamRes.status}: ${await streamRes.text()}`);
  }

  console.log('🟢 SSE stream opened, parsing events...');

  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  let streamBuffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    streamBuffer += decoder.decode(value, { stream: true });
    const lines = streamBuffer.split('\n');
    streamBuffer = lines.pop(); // Keep incomplete line

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const rawJson = line.slice(6).trim();
        if (!rawJson) continue;
        try {
          const event = JSON.parse(rawJson);
          if (event.type === 'reply_chunk') {
            process.stdout.write(event.data.text || '');
          } else if (event.type === 'processing_stage') {
            console.log(`\n[Stage] ${event.data.stage} status=${event.data.status}`);
          } else if (event.type === 'agent_status') {
            console.log(`\n[Status] ${event.data.agent}: ${event.data.status} - ${event.data.message || ''}`);
          } else if (event.type === 'done') {
            console.log('\n🏁 SSE stream signaling done.');
          }
        } catch (e) {
          // ignore parsing error for heartbeats or non-JSON messages
        }
      }
    }
  }

  console.log('\n⏳ Polling for background QA agent completion (checking draft_segments.json)...');
  let segments = null;
  let qaStatus = null;
  const startTime = Date.now();

  while (Date.now() - startTime < 180000) { // Timeout after 3 minutes
    await new Promise(resolve => setTimeout(resolve, 5000));

    // Fetch messages
    const msgRes = await fetch(`${BASE_URL}/api/v1/sessions/${sessionId}/messages`, {
      headers: { 'Cookie': cookieHeader }
    });
    if (!msgRes.ok) {
      console.log(`[Poll] Failed to fetch messages, status=${msgRes.status}`);
      continue;
    }

    const messages = await msgRes.json();
    const assistantMsg = messages.find(m => m.role === 'assistant' && m.content.includes('__DRAFT_READY__'));
    if (!assistantMsg) {
      console.log('[Poll] No assistant message with __DRAFT_READY__ yet');
      continue;
    }

    const lines = assistantMsg.content.split('\n');
    const vfsLine = lines.find(l => l.startsWith('__VFS_FILES__:'));
    if (!vfsLine) {
      console.log('[Poll] No __VFS_FILES__ in assistant message yet');
      continue;
    }

    try {
      const base64Vfs = vfsLine.slice('__VFS_FILES__:'.length).trim();
      const vfsJson = JSON.parse(Buffer.from(base64Vfs, 'base64').toString('utf8'));
      const draftSegmentsJson = vfsJson['draft_segments.json'];
      if (!draftSegmentsJson) {
        console.log('[Poll] draft_segments.json not in VFS yet');
        continue;
      }

      segments = JSON.parse(draftSegmentsJson);
      qaStatus = segments.__qaStatus;
      console.log(`[Poll] Current QA status: ${qaStatus ? qaStatus.status : 'undefined'}`);

      if (qaStatus && (qaStatus.status === 'complete' || qaStatus.status === 'failed')) {
        break;
      }
    } catch (err) {
      console.log('[Poll] Error parsing VFS JSON:', err.message);
    }
  }

  if (!segments) {
    throw new Error('Timeout: Failed to retrieve draft_segments.json VFS file within 3 minutes');
  }

  console.log('✅ Successfully retrieved draft_segments.json!');

  // Print QA results
  qaStatus = segments.__qaStatus;
  console.log('================ QA Run Summary ================');
  console.log('QA Status:', JSON.stringify(qaStatus, null, 2));

  let corrected = 0;
  let warnings = 0;
  
  // Note: draftSegments keys are seg_XXXX
  for (const segId of Object.keys(segments)) {
    if (segId.startsWith('seg_')) {
      const seg = segments[segId];
      console.log(`\nSegment #${segId}:`);
      console.log('Target:', seg.target);
      if (seg.status) {
        console.log('Status:', seg.status);
      }
      if (seg.changes && seg.changes.length > 0) {
        console.log('Changes:', JSON.stringify(seg.changes));
        corrected += seg.changes.length;
      }
      if (seg.reviewIssues && seg.reviewIssues.length > 0) {
        console.log('Review Issues:', JSON.stringify(seg.reviewIssues));
        warnings += seg.reviewIssues.length;
      }
    }
  }

  console.log('\n================ Check Details ================');
  console.log(`Total Auto-fixed changes: ${corrected}`);
  console.log(`Total Pending review warnings: ${warnings}`);

  if (qaStatus && qaStatus.status === 'complete') {
    console.log('🎉 Smoke test PASSED: QA Agent completed successfully!');
  } else {
    console.log('⚠️ Warning: QA Status is not complete.');
  }
}

runSmokeTest().catch(err => {
  console.error('❌ Smoke test failed:', err);
  process.exit(1);
});
