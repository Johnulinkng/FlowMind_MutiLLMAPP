import * as fsSync from "fs";
import * as path from "path";

const DEFAULT_ARK_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3";
const DEFAULT_ARK_OCR_MODEL = "doubao-seed-2-0-lite-260215";
const FILE_READY_TIMEOUT_MS = 90_000;
const FILE_READY_POLL_MS = 2_000;
const INVALID_STATE_RETRY_DELAYS_MS = [500, 1_000, 2_000];

const DEFAULT_ARK_PROMPT =
    "你是一个精英级文档数据提取器。请精确提取该文档的所有原版文字内容、图表信息、排版结构。请务必使用 Markdown 格式（例如标题层级、列表、加粗等）完美还原文档的版式。不要做任何总结、省略或改变原意，仅仅输出格式化后的原始正文与数据即可。";

const MIME_MAP: Record<string, string> = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".txt": "text/plain",
    ".md": "text/plain",
};

export function getMimeType(filename: string): string {
    const ext = path.extname(filename).toLowerCase();
    return MIME_MAP[ext] ?? "application/octet-stream";
}

function getArkApiKey(): string {
    const apiKey = process.env.ARK_API_KEY;
    if (!apiKey) {
        throw new Error("[ArkFile] ARK_API_KEY not configured");
    }
    return apiKey;
}

function getArkBaseUrl(): string {
    return process.env.ARK_BASE_URL || DEFAULT_ARK_BASE_URL;
}

function safeJson(raw: string): any {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function sanitizeErrorBody(raw: string): string {
    const text = raw.trim();
    if (!text) return "(empty response body)";
    return text.length > 500 ? `${text.slice(0, 500)}...` : text;
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function getResponseErrorMessage(payload: any): string {
    return payload?.error?.message || payload?.message || "";
}

function getResponseErrorCode(payload: any): string {
    return payload?.error?.code || payload?.code || "";
}

type ArkFileStatusInfo = {
    raw: any;
    state: string;
    message: string;
};

export type ArkCancellationCheck = () => Promise<boolean>;

export class DocumentProcessingCancelledError extends Error {
    constructor(message = "[ArkFile] Document processing cancelled") {
        super(message);
        this.name = "DocumentProcessingCancelledError";
    }
}

function normalizeState(payload: any): string {
    const stateCandidate =
        payload?.state ??
        payload?.status ??
        payload?.data?.state ??
        payload?.data?.status ??
        payload?.file?.state ??
        payload?.file?.status;
    if (typeof stateCandidate !== "string") return "";
    return stateCandidate.trim().toLowerCase();
}

function extractTextFromResponse(payload: any): string {
    const pieces: string[] = [];
    const push = (value: unknown) => {
        if (typeof value === "string" && value.trim()) {
            pieces.push(value.trim());
        }
    };

    push(payload?.output_text);
    if (Array.isArray(payload?.output_text)) {
        for (const item of payload.output_text) push(item);
    }

    const outputCandidates = [payload?.output, payload?.response?.output, payload?.data?.output];
    for (const output of outputCandidates) {
        if (!Array.isArray(output)) continue;
        for (const item of output) {
            push(item?.text);
            if (!Array.isArray(item?.content)) continue;
            for (const part of item.content) {
                if (part?.type === "output_text") {
                    push(part?.text);
                } else {
                    push(part?.text);
                }
            }
        }
    }

    return pieces.join("\n\n").trim();
}

async function throwIfCancelled(cancellationCheck?: ArkCancellationCheck): Promise<void> {
    if (!cancellationCheck) return;
    if (await cancellationCheck()) {
        throw new DocumentProcessingCancelledError();
    }
}

export async function uploadToArkFiles(localPath: string, filename: string): Promise<string> {
    const apiKey = getArkApiKey();
    const baseUrl = getArkBaseUrl();
    const mimeType = getMimeType(filename);
    const fileBuffer = fsSync.readFileSync(localPath);

    const form = new FormData();
    form.append("purpose", "user_data");
    form.append("file", new Blob([fileBuffer], { type: mimeType }), filename);

    const response = await fetch(`${baseUrl}/files`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiKey}`,
        },
        body: form,
    });

    const raw = await response.text();
    const json = safeJson(raw);
    if (!response.ok) {
        throw new Error(`[ArkFile] File upload failed (${response.status}): ${sanitizeErrorBody(raw)}`);
    }

    const fileId = json?.id || json?.data?.id;
    if (!fileId || typeof fileId !== "string") {
        throw new Error(`[ArkFile] Upload succeeded but file id missing: ${sanitizeErrorBody(raw)}`);
    }

    console.log(`[ArkFile] Uploaded: ${filename} -> file_id=${fileId}`);
    return fileId;
}

export async function getArkFile(fileId: string): Promise<ArkFileStatusInfo> {
    const apiKey = getArkApiKey();
    const baseUrl = getArkBaseUrl();
    const encodedId = encodeURIComponent(fileId);

    const response = await fetch(`${baseUrl}/files/${encodedId}`, {
        method: "GET",
        headers: {
            Authorization: `Bearer ${apiKey}`,
        },
    });

    const raw = await response.text();
    const json = safeJson(raw);
    if (!response.ok) {
        throw new Error(
            `[ArkFile] Get file status failed for ${fileId} (${response.status}): ${sanitizeErrorBody(raw)}`
        );
    }

    return {
        raw: json,
        state: normalizeState(json),
        message: getResponseErrorMessage(json),
    };
}

export async function waitForArkFileReady(
    fileId: string,
    options?: { timeoutMs?: number; pollMs?: number; cancellationCheck?: ArkCancellationCheck }
): Promise<ArkFileStatusInfo> {
    const timeoutMs = options?.timeoutMs ?? FILE_READY_TIMEOUT_MS;
    const pollMs = options?.pollMs ?? FILE_READY_POLL_MS;
    const deadline = Date.now() + timeoutMs;

    const readyStates = new Set(["active", "completed", "succeeded"]);
    const pendingStates = new Set(["processing", "in_progress", "pending", "queued", "uploaded"]);
    const failedStates = new Set(["failed", "error", "cancelled", "expired"]);

    while (Date.now() < deadline) {
        await throwIfCancelled(options?.cancellationCheck);
        const info = await getArkFile(fileId);
        const state = info.state || "unknown";

        if (readyStates.has(state)) {
            console.log(`[ArkFile] File ready: ${fileId} state=${state}`);
            return info;
        }

        if (failedStates.has(state)) {
            throw new Error(
                `[ArkFile] File ${fileId} entered failed state=${state}${info.message ? `: ${info.message}` : ""}`
            );
        }

        if (!pendingStates.has(state) && state !== "unknown") {
            console.log(`[ArkFile] Waiting file ${fileId}, unrecognized state=${state}`);
        }

        await throwIfCancelled(options?.cancellationCheck);
        await sleep(pollMs);
    }

    throw new Error(`[ArkFile] Timeout waiting file ${fileId} to become ready within ${timeoutMs}ms`);
}

export async function deleteArkFile(fileId: string): Promise<void> {
    const apiKey = process.env.ARK_API_KEY;
    if (!apiKey) return;
    const baseUrl = getArkBaseUrl();
    const encodedId = encodeURIComponent(fileId);

    try {
        const response = await fetch(`${baseUrl}/files/${encodedId}`, {
            method: "DELETE",
            headers: {
                Authorization: `Bearer ${apiKey}`,
            },
        });
        if (!response.ok) {
            const raw = await response.text();
            console.warn(`[ArkFile] Failed to delete file ${fileId} (${response.status}): ${sanitizeErrorBody(raw)}`);
            return;
        }
        console.log(`[ArkFile] Deleted remote file: ${fileId}`);
    } catch (err: any) {
        console.warn(`[ArkFile] Failed to delete file ${fileId}: ${err?.message || err}`);
    }
}

export async function extractTextWithArk(
    localPath: string,
    filename: string,
    prompt = DEFAULT_ARK_PROMPT,
    options?: { cancellationCheck?: ArkCancellationCheck }
): Promise<string> {
    const apiKey = getArkApiKey();
    const baseUrl = getArkBaseUrl();
    const model = process.env.ARK_OCR_MODEL || DEFAULT_ARK_OCR_MODEL;
    let fileId = "";

    try {
        await throwIfCancelled(options?.cancellationCheck);
        fileId = await uploadToArkFiles(localPath, filename);
        await waitForArkFileReady(fileId, { cancellationCheck: options?.cancellationCheck });

        let responseText = "";
        for (let attempt = 0; attempt <= INVALID_STATE_RETRY_DELAYS_MS.length; attempt += 1) {
            await throwIfCancelled(options?.cancellationCheck);
            const response = await fetch(`${baseUrl}/responses`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    model,
                    input: [
                        {
                            role: "user",
                            content: [
                                {
                                    type: "input_file",
                                    file_id: fileId,
                                },
                                {
                                    type: "input_text",
                                    text: prompt,
                                },
                            ],
                        },
                    ],
                }),
            });

            const raw = await response.text();
            const json = safeJson(raw);
            if (response.ok) {
                responseText = raw;
                break;
            }

            const isInvalidState =
                response.status === 403 &&
                getResponseErrorCode(json) === "OperationDenied.InvalidState";
            if (isInvalidState && attempt < INVALID_STATE_RETRY_DELAYS_MS.length) {
                const delay = INVALID_STATE_RETRY_DELAYS_MS[attempt]!;
                console.log(`[ArkFile] Responses got InvalidState for ${fileId}, retry in ${delay}ms`);
                await throwIfCancelled(options?.cancellationCheck);
                await sleep(delay);
                continue;
            }

            throw new Error(`[ArkFile] Responses request failed (${response.status}): ${sanitizeErrorBody(raw)}`);
        }

        const json = safeJson(responseText);
        const text = extractTextFromResponse(json);
        await throwIfCancelled(options?.cancellationCheck);
        if (!text) {
            throw new Error(`[ArkFile] Empty OCR text from responses payload: ${sanitizeErrorBody(responseText)}`);
        }

        console.log(`[ArkFile] Extracted ${text.length} chars from ${filename}`);
        return text;
    } finally {
        if (fileId) {
            await deleteArkFile(fileId);
        }
    }
}
