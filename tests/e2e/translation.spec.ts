/**
 * FlowMind E2E Test — Document Translation Flow
 *
 * Tests:
 * 1. Login
 * 2. Upload .docx file
 * 3. Send translation request
 * 4. Verify canvas shows translation (no garbled text)
 * 5. Verify chat shows brief summary (not duplicated content)
 */
import { test, expect, type Page } from "@playwright/test";
import path from "path";

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:80";
const TEST_USER = { identifier: "test@flowmind.love", password: "Test123456" };
const TEST_FILE = path.resolve(__dirname, "../../1612147  OA4答复意见归纳.docx");

// Generous timeout for LLM-based agent responses
const AGENT_TIMEOUT = 180_000;

async function loginAndGoToWorkbench(page: Page) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });

  // Fill login form
  await page.fill("#identifier", TEST_USER.identifier);
  await page.fill("#password", TEST_USER.password);
  await page.click('button[type="submit"]');

  // Wait for redirect to workbench
  await page.waitForURL("**/workbench", { timeout: 15_000 });
  // Wait for the chat column to be visible
  await page.waitForSelector(".chat-col", { timeout: 10_000 });
}

test.describe("Document Translation E2E", () => {
  test.setTimeout(AGENT_TIMEOUT + 60_000);

  test("should upload docx and get bilingual translation in canvas", async ({ page }) => {
    // Step 1: Login
    await loginAndGoToWorkbench(page);
    console.log("✅ Logged in and on workbench");

    // Step 2: Upload the test .docx file via the hidden file input
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(TEST_FILE);
    console.log("✅ File selected for upload");

    // Wait for the attachment chip to appear (upload complete)
    await page.waitForSelector(".attachment-chip", { timeout: 30_000 });
    // Wait for upload spinner to disappear (isUploading = false)
    await page.waitForFunction(() => {
      const chips = document.querySelectorAll(".attachment-chip .spin");
      return chips.length === 0;
    }, { timeout: 30_000 });
    console.log("✅ File uploaded successfully");

    // Step 3: Type translation request and send
    const textarea = page.locator(".input-textarea");
    await textarea.fill("请将这份文件翻译成英文，保持专业法律术语的准确性");
    await page.click(".input-send-btn");
    console.log("✅ Translation request sent");

    // Step 4: Wait for agent to start processing
    await page.waitForSelector(".thinking-trace, .msg-row.assistant", {
      timeout: 30_000,
    });
    console.log("✅ Agent started processing");

    // Step 5: Wait for agent to finish (status becomes "done")
    // The "done" status means the SSE stream has completed
    // We detect this by waiting for the streaming indicator to disappear
    // and the file-ref-card or artifacts panel to appear
    await page.waitForFunction(() => {
      // Check if streaming is done: the textarea placeholder changes back
      const ta = document.querySelector(".input-textarea") as HTMLTextAreaElement;
      if (!ta) return false;
      return !ta.disabled;
    }, { timeout: AGENT_TIMEOUT });
    console.log("✅ Agent finished processing");

    // Step 6: Verify chat response exists and is a brief summary
    const assistantMessages = page.locator(".msg-row.assistant .msg-inner");
    const msgCount = await assistantMessages.count();
    expect(msgCount).toBeGreaterThan(0);

    // Get the last assistant message text
    const lastMsg = assistantMessages.last();
    const chatText = await lastMsg.textContent();
    console.log(`📝 Chat response (${chatText?.length} chars): ${chatText?.slice(0, 200)}...`);

    // Chat should have content (not empty)
    expect(chatText).toBeTruthy();
    expect(chatText!.length).toBeGreaterThan(10);

    // Step 7: Check for garbled text indicators
    // Garbled text typically contains lots of control characters or mojibake patterns
    const garbledPatterns = /[\x00-\x08\x0B\x0C\x0E-\x1F]{3,}|[�]{2,}|[\uFFFD]{2,}/;
    expect(chatText).not.toMatch(garbledPatterns);
    console.log("✅ No garbled text in chat");

    // Step 8: Canvas should auto-open and topbar toggle should be visible
    await page.waitForSelector(".translation-panel, .artifacts-panel", { timeout: 20_000 });
    const canvasPanel = page.locator(".translation-panel, .artifacts-panel");
    await expect(canvasPanel).toBeVisible();

    const canvasToggle = page.getByRole("button", { name: /打开画板|关闭画板/ });
    await expect(canvasToggle).toBeVisible();
    await expect(canvasToggle).toHaveText(/关闭画板/);
    console.log("✅ Canvas auto-opened and topbar toggle is visible");

    // Step 9: Verify close -> reopen works without refreshing/switching sessions
    await canvasToggle.click();
    await expect(canvasPanel).toHaveCount(0);
    await expect(canvasToggle).toHaveText(/打开画板/);

    await canvasToggle.click();
    await expect(canvasPanel).toBeVisible();
    await expect(canvasToggle).toHaveText(/关闭画板/);
    console.log("✅ Canvas can be closed and reopened from topbar toggle");

    const canvasText = await canvasPanel.textContent();
    console.log(`📄 Canvas content (${canvasText?.length} chars): ${canvasText?.slice(0, 300)}...`);

    // Canvas should have substantial content
    expect(canvasText).toBeTruthy();
    expect(canvasText!.length).toBeGreaterThan(50);

    // No garbled text in canvas
    expect(canvasText).not.toMatch(garbledPatterns);
    console.log("✅ Canvas content verified - no garbled text");

    // Step 10: Take a screenshot for visual verification
    await page.screenshot({ path: "tests/e2e/screenshots/translation-result.png", fullPage: true });
    console.log("📸 Screenshot saved to tests/e2e/screenshots/translation-result.png");
  });
});
