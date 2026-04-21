#!/usr/bin/env python3
"""
End-to-end API test for FlowMind translation and patent OA analysis.
"""
import json
import time
import http.client
import urllib.parse
import ssl

BASE_HOST = "www.flowmind.love"
ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE

session_cookie = None

def request(method, path, data=None, headers=None, stream=False):
    global session_cookie
    conn = http.client.HTTPSConnection(BASE_HOST, context=ctx)
    h = {"Content-Type": "application/json"}
    if session_cookie:
        h["Cookie"] = session_cookie
    if headers:
        h.update(headers)
    body = json.dumps(data).encode() if data else None
    conn.request(method, path, body=body, headers=h)
    resp = conn.getresponse()
    # capture set-cookie
    sc = resp.getheader("set-cookie")
    if sc:
        parts = sc.split(";")[0]
        session_cookie = parts
    if stream:
        return resp
    raw = resp.read()
    return resp.status, raw.decode("utf-8", errors="replace")

# ============================================================
print("\n=== [1] Login ===")
status, body = request("POST", "/api/auth/login", {"username": "1", "password": "1"})
print(f"Status: {status}, Body: {body[:200]}")
assert status in (200, 201), f"Login failed: {status}"
print(f"Session cookie: {session_cookie[:80]}...")

# ============================================================
print("\n=== [2] Session check ===")
status, body = request("GET", "/api/session")
print(f"Status: {status}, Body: {body[:200]}")
assert status == 200, "Session check failed"

# ============================================================
print("\n=== [3] TRANSLATION TEST ===")
q = "请帮我翻译以下专利说明书段落：本发明涉及一种基于参照物位置定位图片中目标地理位置的方法，主要步骤包括：获取参照物坐标信息，计算目标相对位置关系，确定目标地理坐标。本方法具有定位精度高的优点。"
encoded_q = urllib.parse.quote(q)
path = f"/api/v1/legal/stream?q={encoded_q}"

print(f"Query path (first 100 chars): {path[:100]}")
print("Streaming response:")

resp = request("GET", path, stream=True)
print(f"HTTP Status: {resp.status}")
total_text = ""
done = False
chunks_read = 0
start = time.time()
while not done and time.time() - start < 90:
    line = resp.readline()
    if not line:
        break
    line = line.decode("utf-8", errors="replace").strip()
    if not line:
        continue
    if line.startswith("data: "):
        try:
            ev = json.loads(line[6:])
            etype = ev.get("type", "")
            if etype == "reply_chunk":
                chunk = ev.get("data", {}).get("text", "")
                total_text += chunk
                chunks_read += 1
                if chunks_read <= 3:
                    print(f"  chunk[{chunks_read}]: {chunk[:80]}")
            elif etype == "vfs_update":
                print(f"  [VFS_UPDATE] path={ev['data'].get('path')} content_len={len(ev['data'].get('content',''))}")
            elif etype == "agent_status":
                print(f"  [STATUS] agent={ev['data'].get('agent')} status={ev['data'].get('status')}")
            elif etype == "done":
                done = True
                print("  [DONE]")
        except Exception as e:
            print(f"  parse err: {e} line={line[:80]}")

print(f"\nTranslation RESULT ({chunks_read} chunks, {len(total_text)} chars):")
print(total_text[:500])
assert chunks_read > 0 or "DONE" in total_text or done, "Translation produced NO output!"
print("✅ Translation test PASSED")

# ============================================================
print("\n=== [4] PATENT OA ANALYSIS TEST ===")
q2 = "权利要求1涉及一种图像地理定位方法，请分析'基于参照物位置定位图片中另一目标地理位置'这一技术特征的含义，并在专利法的新颖性和创造性视角下说明如何进行专利性评估。"
encoded_q2 = urllib.parse.quote(q2)
path2 = f"/api/v1/legal/stream?q={encoded_q2}"

resp2 = request("GET", path2, stream=True)
print(f"HTTP Status: {resp2.status}")
total_text2 = ""
done2 = False
chunks2 = 0
start2 = time.time()
while not done2 and time.time() - start2 < 120:
    line = resp2.readline()
    if not line:
        break
    line = line.decode("utf-8", errors="replace").strip()
    if not line:
        continue
    if line.startswith("data: "):
        try:
            ev = json.loads(line[6:])
            etype = ev.get("type", "")
            if etype == "reply_chunk":
                chunk = ev.get("data", {}).get("text", "")
                total_text2 += chunk
                chunks2 += 1
                if chunks2 <= 3:
                    print(f"  chunk[{chunks2}]: {chunk[:80]}")
            elif etype == "vfs_update":
                print(f"  [VFS_UPDATE] path={ev['data'].get('path')} content_len={len(ev['data'].get('content',''))}")
            elif etype == "agent_status":
                print(f"  [STATUS] agent={ev['data'].get('agent')} status={ev['data'].get('status')}")
            elif etype == "done":
                done2 = True
                print("  [DONE]")
        except Exception as e:
            print(f"  parse err: {e}")

print(f"\nOA Analysis RESULT ({chunks2} chunks, {len(total_text2)} chars):")
print(total_text2[:500])
assert chunks2 > 0 or done2, "OA Analysis produced NO output!"
print("✅ Patent OA Analysis test PASSED")

print("\n\n🎉 ALL E2E TESTS PASSED!")
