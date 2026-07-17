import { globalVFS } from "../middleware/filesystem";
import { getBus } from "../stream/agent-bus";
import { chatCompletion, type LLMMessage } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildTranslationQASlidingWindowPrompt, buildTranslationQASystemPrompt, buildTranslationQATerminologyPrompt } from "../prompts";
import * as crypto from "node:crypto";
import { throwIfExecutionCancelled } from "../stream/cancellation";

interface Segment {
    id: string;
    source: string;
    target: string;
    userOverridden?: boolean;
    changes?: any[];
    reviewIssues?: any[];
    status?: string;
    order: number;
}

interface TermOccurrence {
    id: string;
    source: string;
    target: string;
}

interface TermCandidate {
    term: string;
    occurrences: TermOccurrence[];
}

function cleanAndParseJson(raw: string): any {
    if (!raw) return {};
    let stripped = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const first = stripped.indexOf("{");
    const last = stripped.lastIndexOf("}");
    const candidate = first >= 0 && last > first ? stripped.slice(first, last + 1) : stripped;

    try {
        return JSON.parse(candidate);
    } catch (e: any) {
        // Try to escape unescaped control characters and unescaped inner quotes
        let escaped = "";
        let inString = false;
        let backslash = false;
        for (let i = 0; i < candidate.length; i++) {
            const ch = candidate[i]!;
            if (backslash) {
                escaped += ch;
                backslash = false;
                continue;
            }
            if (ch === "\\") {
                escaped += ch;
                backslash = true;
                continue;
            }
            if (ch === "\"") {
                if (inString) {
                    // Look ahead
                    let lookAhead = "";
                    for (let j = i + 1; j < candidate.length; j++) {
                        const nextCh = candidate[j]!;
                        if (nextCh > " ") {
                            lookAhead = nextCh;
                            break;
                        }
                    }
                    if (lookAhead && !["}", "]", ",", ":"].includes(lookAhead)) {
                        escaped += "\\\"";
                        continue;
                    }
                }
                inString = !inString;
                escaped += ch;
                continue;
            }
            if (inString && ch < " ") {
                if (ch === "\n") escaped += "\\n";
                else if (ch === "\r") escaped += "\\r";
                else if (ch === "\t") escaped += "\\t";
                continue;
            }
            escaped += ch;
        }

        try {
            return JSON.parse(escaped);
        } catch (finalErr: any) {
            let repaired = escaped;
            if (inString) repaired += '"';
            let openBraces = 0;
            let openBrackets = 0;
            let inStr = false;
            let esc = false;
            for (const c of repaired) {
                if (esc) { esc = false; continue; }
                if (c === '\\') { esc = true; continue; }
                if (c === '"') { inStr = !inStr; continue; }
                if (inStr) continue;
                if (c === '{') openBraces++;
                else if (c === '}') openBraces--;
                else if (c === '[') openBrackets++;
                else if (c === ']') openBrackets--;
            }
            for (let i = 0; i < openBrackets; i++) repaired += ']';
            for (let i = 0; i < openBraces; i++) repaired += '}';

            try {
                return JSON.parse(repaired);
            } catch (err) {
                throw new Error(`JSON parse failed: ${finalErr.message}`);
            }
        }
    }
}

async function chatCompletionWithRetry(
    model: string,
    messages: LLMMessage[],
    maxTokens: number,
    temperature = 0,
    options?: any,
    maxRetries = 3,
    threadId?: string,
): Promise<any> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        if (threadId) throwIfExecutionCancelled(threadId);
        try {
            return await chatCompletion(model, messages, undefined, maxTokens, temperature, options);
        } catch (err: any) {
            console.warn(`[QA Agent] LLM call failed (attempt ${attempt}/${maxRetries}): ${err.message || err}`);
            if (attempt === maxRetries) {
                throw err;
            }
            await new Promise((resolve) => setTimeout(resolve, 1500));
        }
    }
}

async function runWithConcurrency<T>(
    items: T[],
    worker: (item: T) => Promise<void>,
    concurrency: number
): Promise<void> {
    let index = 0;
    const run = async () => {
        while (index < items.length) {
            const current = items[index];
            index += 1;
            if (typeof current === "undefined") continue;
            await worker(current);
        }
    };
    const slots = Array.from({ length: Math.max(1, concurrency) }, () => run());
    await Promise.all(slots);
}

function extractCandidates(segments: Segment[]): TermCandidate[] {
    const wordMap = new Map<string, TermOccurrence[]>();
    const STOP_WORDS = new Set([
        "the", "and", "for", "with", "this", "that", "from", "into", "said", "each", "such",
        "both", "some", "any", "other", "under", "over", "were", "been", "have", "here", "there",
        "then", "when", "than", "will", "would", "should", "could", "are", "was", "has", "had",
        "its", "their", "our", "your", "his", "her", "but", "not", "only", "also", "wherein",
        "thereof", "thereto", "therein", "about", "above", "below", "between", "through",
        "during", "before", "after", "while", "against", "among", "throughout", "upon", "within"
    ]);

    for (const seg of segments) {
        const matches = seg.source.match(/[a-zA-Z-]{3,}/g) || [];
        const uniqueInSeg = new Set(matches.map(w => w.toLowerCase()));
        for (const word of uniqueInSeg) {
            if (STOP_WORDS.has(word)) continue;
            if (!wordMap.has(word)) {
                wordMap.set(word, []);
            }
            wordMap.get(word)!.push({
                id: seg.id,
                source: seg.source,
                target: seg.target
            });
        }
    }

    const candidates: TermCandidate[] = [];
    for (const [term, occurrences] of wordMap.entries()) {
        if (occurrences.length >= 2) {
            candidates.push({ term, occurrences });
        }
    }

    candidates.sort((a, b) => b.occurrences.length - a.occurrences.length);
    return candidates.slice(0, 30);
}

async function saveVfsToDatabase(threadId: string): Promise<void> {
    // Workflow-task persistence is driven by VFS events in the Gateway. Re-emit
    // the current snapshot instead of PATCHing a not-yet-created assistant message.
    const allPaths = globalVFS.list();
    const persistedFiles: Record<string, string> = {};

    function isCanvasPersistedVfsPath(path: string): boolean {
        const set = new Set([
            "draft.txt",
            "canvas_artifacts.json",
            "opinion_response.txt",
            "claims_amendment.txt",
            "oa_stage0_reasoning_report.json",
            "oa_evidence_validation.json",
            "oa_stage0_context.json",
            "oa_final_quality_review.json",
            "source.txt",
            "facts.txt",
            "segments.json",
            "draft_segments.json",
            "translation_manifest.json",
            "translation_edits.json",
            "translation_qa_versions.json",
            "translation_review_items.json"
        ]);
        return set.has(path) || path.startsWith("translations/");
    }

    for (const filePath of allPaths) {
        if (isCanvasPersistedVfsPath(filePath)) {
            const content = globalVFS.read(filePath);
            if (content !== null) {
                persistedFiles[filePath] = content;
            }
        }
    }

    const bus = getBus(threadId);
    for (const [path, content] of Object.entries(persistedFiles)) {
        bus?.emit_vfs(path, content);
    }
}

export async function triggerTranslationQA(
    threadId: string,
    targetLanguage = "zh"
): Promise<{ status: "success" | "review_required"; issueCount: number; autoFixCount: number }> {
    return globalVFS.runWithThread(threadId, async () => {
        const bus = getBus(threadId);
        console.log(`[QA Agent] Triggered QA for thread ${threadId}`);

        try {
            // Check if multi-document manifest exists
            const manifestRaw = globalVFS.read("translation_manifest.json");
            let allPassed = true;
            let issueCount = 0;
            let autoFixCount = 0;
            if (manifestRaw) {
                try {
                    const manifest = JSON.parse(manifestRaw);
                    console.log(`[QA Agent] Found translation manifest with ${manifest.documents?.length} documents`);
                    for (const doc of manifest.documents || []) {
                        const result = await runQAOnDocumentPaths(threadId, doc.segmentsPath, doc.draftSegmentsPath, doc.draftPath, targetLanguage);
                        allPassed = result.completed && allPassed;
                        issueCount += result.issueCount;
                        autoFixCount += result.autoFixCount;
                    }
                    // Reconstruct the root draft.txt
                    const combinedDraft = (manifest.documents || [])
                        .map((doc: any) => `## ${doc.title}\n\n${globalVFS.read(doc.draftPath) || ""}`)
                        .join("\n\n")
                        .trim();
                    globalVFS.write("draft.txt", combinedDraft);
                    bus?.emit_vfs("draft.txt", combinedDraft);
                    bus?.emit_draft_snapshot(combinedDraft);
                    console.log(`[QA Agent] Multi-doc QA complete, updated combined draft.txt`);
                } catch (err: any) {
                    console.error(`[QA Agent] Failed to parse translation manifest: ${err.message}`);
                    allPassed = false;
                }
            } else {
                // Single document QA
                const result = await runQAOnDocumentPaths(threadId, "segments.json", "draft_segments.json", "draft.txt", targetLanguage);
                allPassed = result.completed;
                issueCount = result.issueCount;
                autoFixCount = result.autoFixCount;
            }
            if (!allPassed) throw new Error("Translation QA did not complete for every document.");
            return {
                status: issueCount > 0 ? "review_required" : "success",
                issueCount,
                autoFixCount,
            };
        } finally {
            // Always save to database at the end of the entire QA process!
            await saveVfsToDatabase(threadId);
        }
    });
}

async function runQAOnDocumentPaths(
    threadId: string,
    segmentsPath: string,
    draftSegmentsPath: string,
    draftPath: string,
    targetLanguage: string
): Promise<{ completed: boolean; issueCount: number; autoFixCount: number }> {
    const bus = getBus(threadId);
    console.log(`[QA Agent] Starting QA on document paths: segments=${segmentsPath}, draftSegments=${draftSegmentsPath}`);

    let draftSegmentsData: Record<string, any> = {};
    try {
        const rawDraftSegs = globalVFS.read(draftSegmentsPath);
        if (rawDraftSegs) {
            draftSegmentsData = JSON.parse(rawDraftSegs);
        }
    } catch (err: any) {
        console.error(`[QA Agent] Failed to read/parse ${draftSegmentsPath}: ${err.message}`);
        return { completed: false, issueCount: 0, autoFixCount: 0 };
    }

    const existingQaStatus = String((draftSegmentsData as any)?.__qaStatus?.status || "");
    if (["complete", "review_required"].includes(existingQaStatus)) {
        return {
            completed: true,
            issueCount: Number((draftSegmentsData as any).__qaStatus?.issueCount || 0),
            autoFixCount: Number((draftSegmentsData as any).__qaStatus?.autoFixCount || 0),
        };
    }

    // Set status to in_progress and write immediately so frontend can show "质检进行中..."
    draftSegmentsData.__qaStatus = { status: "in_progress", ts: Date.now() };
    globalVFS.write(draftSegmentsPath, JSON.stringify(draftSegmentsData, null, 2));
    bus?.emit_vfs(draftSegmentsPath, JSON.stringify(draftSegmentsData, null, 2));
    await saveVfsToDatabase(threadId);

    try {
        const rawSegments = globalVFS.read(segmentsPath);
        if (!rawSegments) {
            throw new Error(`Segments metadata file ${segmentsPath} not found in VFS`);
        }
        const segmentsMeta: any[] = JSON.parse(rawSegments);

        // Build our list of active segments mapping meta to targets
        const segments: Segment[] = segmentsMeta.map(meta => {
            const draftVal = draftSegmentsData[meta.id];
            let target = "";
            let userOverridden = false;
            let changes: any[] = [];
            let reviewIssues: any[] = [];
            let status = "translated";

            if (draftVal) {
                if (typeof draftVal === "string") {
                    target = draftVal;
                } else {
                    target = draftVal.target || "";
                    userOverridden = !!draftVal.userOverridden;
                    changes = Array.isArray(draftVal.changes) ? draftVal.changes : [];
                    reviewIssues = Array.isArray(draftVal.reviewIssues) ? draftVal.reviewIssues : [];
                    status = draftVal.status || "translated";
                }
            }

            return {
                id: meta.id,
                source: meta.source || "",
                target,
                userOverridden,
                changes,
                reviewIssues,
                status,
                order: typeof meta.order === "number" ? meta.order : 0
            };
        });

        // Filter and sort
        const sortedSegments = segments.slice().sort((a, b) => a.order - b.order);

        // Step 1: Candidate Terminology Drift
        const candidates = extractCandidates(sortedSegments);
        let terminologyIssues: any[] = [];
        if (candidates.length > 0) {
            console.log(`[QA Agent] Running Terminology Drift check on ${candidates.length} candidates`);
            const termPrompt = buildTranslationQATerminologyPrompt(JSON.stringify(candidates, null, 2));
            const response = await chatCompletionWithRetry(
                resolveModelByRole("review"),
                [
                    { role: "system", content: buildTranslationQASystemPrompt() },
                    { role: "user", content: termPrompt }
                ],
                4096,
                0,
                { responseFormat: { type: "json_object" } }
                ,3,
                threadId,
            );
            const rawContent = response.choices[0]?.message?.content;
            const content = typeof rawContent === "string" ? rawContent : "{}";
            const parsedResult = cleanAndParseJson(content);
            if (Array.isArray(parsedResult.issues)) {
                terminologyIssues = parsedResult.issues;
            }
        }

        // Map terminology drift issues back to segments
        for (const issue of terminologyIssues) {
            if (Array.isArray(issue.conflictSegments)) {
                for (const segId of issue.conflictSegments) {
                    const seg = sortedSegments.find(s => s.id === segId);
                    if (seg && !seg.userOverridden) {
                        // Avoid duplicates
                        const duplicate = (seg.reviewIssues || []).some(
                            (ri: any) => ri.type === "terminology_drift" && ri.message === issue.message
                        );
                        if (!duplicate) {
                            seg.reviewIssues = seg.reviewIssues || [];
                            seg.reviewIssues.push({
                                type: "terminology_drift",
                                severity: issue.severity || "warn",
                                message: issue.message,
                                conflictSegments: issue.conflictSegments
                            });
                        }
                    }
                }
            }
        }

        // Step 2: Sliding Window Consistency checks (Size 15, Overlap 3)
        const windowSize = 15;
        const overlap = 3;
        const windowTasks: Array<{ start: number; win: Segment[] }> = [];
        for (let i = 0; i < sortedSegments.length; i += (windowSize - overlap)) {
            const win = sortedSegments.slice(i, i + windowSize);
            if (win.length === 0) break;
            windowTasks.push({ start: i, win });
            if (i + windowSize >= sortedSegments.length) {
                break;
            }
        }

        const concurrencyLimit = Number(process.env.TRANSLATION_BATCH_CONCURRENCY || 8);
        await runWithConcurrency(windowTasks, async (task) => {
            const { start, win } = task;
            console.log(`[QA Agent] Scanning sliding window [${start} to ${start + win.length}]`);
            const windowJson = JSON.stringify(win.map(s => ({
                id: s.id,
                source: s.source,
                target: s.target
            })), null, 2);

            const windowPrompt = buildTranslationQASlidingWindowPrompt(windowJson);
            const response = await chatCompletionWithRetry(
                resolveModelByRole("review"),
                [
                        { role: "system", content: buildTranslationQASystemPrompt() },
                    { role: "user", content: windowPrompt }
                ],
                4096,
                0,
                { responseFormat: { type: "json_object" } }
                ,3,
                threadId,
            );

            const rawContent = response.choices[0]?.message?.content;
            const content = typeof rawContent === "string" ? rawContent : "{}";
            const parsedResult = cleanAndParseJson(content);

            // Apply auto-fixes
            if (Array.isArray(parsedResult.fixes)) {
                for (const fix of parsedResult.fixes) {
                    const seg = sortedSegments.find(s => s.id === fix.segmentId);
                    if (seg && !seg.userOverridden) {
                        if (seg.target.includes(fix.before)) {
                            seg.target = seg.target.replace(fix.before, fix.after);
                            seg.changes = seg.changes || [];
                            seg.changes.push({
                                type: fix.type || "auto_fix",
                                before: fix.before,
                                after: fix.after,
                                reason: fix.reason || "自动修正"
                            });
                            console.log(`[QA Agent] Applied auto-fix on segment ${seg.id}: "${fix.before}" -> "${fix.after}"`);
                        }
                    }
                }
            }

            // Apply warnings/review issues
            if (Array.isArray(parsedResult.issues)) {
                for (const issue of parsedResult.issues) {
                    const seg = sortedSegments.find(s => s.id === issue.segmentId);
                    if (seg && !seg.userOverridden) {
                        const duplicate = (seg.reviewIssues || []).some(
                            (ri: any) => ri.message === issue.message
                        );
                        if (!duplicate) {
                            seg.reviewIssues = seg.reviewIssues || [];
                            seg.reviewIssues.push({
                                type: issue.type || "consistency_check",
                                severity: issue.severity || "warn",
                                message: issue.message,
                                conflictSegments: issue.conflictSegments || [seg.id]
                            });
                        }
                    }
                }
            }
        }, concurrencyLimit);
        // Set status of all processed segments to "reviewed"
        for (const seg of sortedSegments) {
            seg.status = "reviewed";
        }

        // Construct updated draft_segments mapping
        const nextDraftSegments: Record<string, any> = {};
        for (const seg of sortedSegments) {
            nextDraftSegments[seg.id] = {
                target: seg.target,
                status: seg.status,
                userOverridden: seg.userOverridden,
                changes: seg.changes && seg.changes.length > 0 ? seg.changes : undefined,
                reviewIssues: seg.reviewIssues && seg.reviewIssues.length > 0 ? seg.reviewIssues : undefined
            };
        }

        const issueCount = sortedSegments.reduce((sum, segment) => sum + (segment.reviewIssues?.length || 0), 0);
        const autoFixCount = sortedSegments.reduce((sum, segment) => sum + (segment.changes?.length || 0), 0);

        // Add final status metadata
        nextDraftSegments.__qaStatus = {
            status: issueCount > 0 ? "review_required" : "complete",
            ts: Date.now(),
            reviewedSegments: sortedSegments.length,
            issueCount,
            autoFixCount,
        };

        // Save back to VFS
        globalVFS.write(draftSegmentsPath, JSON.stringify(nextDraftSegments, null, 2));
        bus?.emit_vfs(draftSegmentsPath, JSON.stringify(nextDraftSegments, null, 2));

        // Reconstruct draft.txt
        const nextDraftText = sortedSegments.map(s => s.target).join("\n\n");
        globalVFS.write(draftPath, nextDraftText);
        bus?.emit_vfs(draftPath, nextDraftText);
        bus?.emit_draft_snapshot(nextDraftText);

        const prefix = draftSegmentsPath.includes("/")
            ? draftSegmentsPath.slice(0, draftSegmentsPath.lastIndexOf("/") + 1)
            : "";
        const qaVersionsPath = `${prefix}translation_qa_versions.json`;
        const reviewItemsPath = `${prefix}translation_review_items.json`;
        const beforeDraft = sortedSegments
            .map(segment => String((draftSegmentsData[segment.id] as any)?.target || ""))
            .join("\n\n");
        const segmentDiffs = sortedSegments
            .map(segment => {
                const before = String((draftSegmentsData[segment.id] as any)?.target || "");
                return {
                    segmentId: segment.id,
                    before,
                    after: segment.target,
                    changed: before !== segment.target,
                    changes: segment.changes || [],
                    reviewIssues: segment.reviewIssues || [],
                };
            })
            .filter(diff => diff.changed || diff.reviewIssues.length > 0);
        const versions = {
            version: 1,
            createdAt: new Date().toISOString(),
            drafts: [
                { version: 1, stage: "before_qa", hash: crypto.createHash("sha256").update(beforeDraft).digest("hex") },
                { version: 2, stage: issueCount > 0 ? "qa_review_required" : "qa_complete", hash: crypto.createHash("sha256").update(nextDraftText).digest("hex") },
            ],
            segmentDiffs,
            issueCount,
            autoFixCount,
        };
        const reviewItems = sortedSegments.flatMap(segment => (segment.reviewIssues || []).map(issue => ({
            segmentId: segment.id,
            source: segment.source,
            target: segment.target,
            ...issue,
        })));
        globalVFS.write(qaVersionsPath, JSON.stringify(versions, null, 2));
        globalVFS.write(reviewItemsPath, JSON.stringify({ status: issueCount > 0 ? "review_required" : "complete", items: reviewItems }, null, 2));
        bus?.emit_vfs(qaVersionsPath, JSON.stringify(versions, null, 2));
        bus?.emit_vfs(reviewItemsPath, JSON.stringify({ status: issueCount > 0 ? "review_required" : "complete", items: reviewItems }, null, 2));

        console.log(`[QA Agent] QA finished successfully for ${draftSegmentsPath}`);
        return { completed: true, issueCount, autoFixCount };
    } catch (err: any) {
        console.error(`[QA Agent] QA execution failed for ${draftSegmentsPath}: ${err.message}`);
        // Fallback error status in VFS
        draftSegmentsData.__qaStatus = { status: "failed", error: err.message, ts: Date.now() };
        globalVFS.write(draftSegmentsPath, JSON.stringify(draftSegmentsData, null, 2));
        bus?.emit_vfs(draftSegmentsPath, JSON.stringify(draftSegmentsData, null, 2));
        return { completed: false, issueCount: 0, autoFixCount: 0 };
    }
}
