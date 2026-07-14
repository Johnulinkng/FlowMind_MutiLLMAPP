import { strict as assert } from "node:assert";
import { access } from "node:fs/promises";
import { test } from "node:test";

import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { UnrarError } from "node-unrar-js";

import { ArchiveImportService } from "./archive-import.service";

type ArchiveRecord = Record<string, any>;

function createHarness() {
    const records = new Map<string, ArchiveRecord>();
    const uploads: Array<{ filename: string; intent: string }> = [];
    const store = {
        cases: { findOne: async () => ({ id: "case_test" }) },
        archiveImports: {
            insertOne: async (record: ArchiveRecord) => { records.set(record.id, { ...record }); },
            findOne: async (query: { id: string; lawyerId?: string }) => {
                const record = records.get(query.id);
                return record && (!query.lawyerId || record.lawyerId === query.lawyerId) ? { ...record } : null;
            },
            updateOne: async (query: { id: string }, update: { $set?: ArchiveRecord; $unset?: ArchiveRecord }) => {
                const record = records.get(query.id);
                if (!record) return;
                Object.assign(record, update.$set || {});
                for (const key of Object.keys(update.$unset || {})) delete record[key];
            },
            deleteOne: async (query: { id: string }) => { records.delete(query.id); },
            deleteMany: async () => {},
        },
    };
    const documentsService = {
        uploadDocumentBase64: async (_caseId: string, _lawyerId: string, filename: string, _content: string, intent: string) => {
            uploads.push({ filename, intent });
            return { id: `doc_${uploads.length}`, deduplicated: false };
        },
    };
    return {
        records,
        uploads,
        service: new ArchiveImportService(store as any, documentsService as any),
    };
}

async function createZip(
    entries: Array<{ filename: string; content: string }>,
    password?: string,
): Promise<Buffer> {
    const writer = new ZipWriter(new Uint8ArrayWriter());
    for (const entry of entries) {
        await writer.add(
            entry.filename,
            new TextReader(entry.content),
            password ? { password, encryptionStrength: 3 } : undefined,
        );
    }
    return Buffer.from(await writer.close());
}

test("archive import sends supported ZIP children through lightweight catalog upload", async () => {
    const harness = createHarness();
    const archive = await createZip([
        { filename: "材料/OA.txt", content: "office action" },
        { filename: "材料/说明.md", content: "notes" },
        { filename: "ignore.exe", content: "unsupported" },
    ]);

    const result = await harness.service.createImport(
        "case_test",
        "lawyer_test",
        "materials.zip",
        archive.toString("base64"),
    );

    if (result.status !== "completed") throw new Error("Expected completed archive import");
    assert.equal(result.imported, 2);
    assert.equal(result.skipped, 1);
    assert.deepEqual(harness.uploads, [
        { filename: "材料/OA.txt", intent: "agent_read" },
        { filename: "材料/说明.md", intent: "agent_read" },
    ]);
});

test("encrypted ZIP creates no child until the correct password is supplied", async () => {
    const harness = createHarness();
    const archive = await createZip([{ filename: "OA.txt", content: "secret office action" }], "correct-password");

    const waiting = await harness.service.createImport(
        "case_test",
        "lawyer_test",
        "encrypted.zip",
        archive.toString("base64"),
    );
    assert.equal(waiting.status, "password_required");
    assert.equal(harness.uploads.length, 0);

    const wrong = await harness.service.unlockImport(waiting.importId, "lawyer_test", "wrong-password");
    assert.equal(wrong.status, "password_required");
    assert.equal(harness.uploads.length, 0);

    const completed = await harness.service.unlockImport(waiting.importId, "lawyer_test", "correct-password");
    if (completed.status !== "completed") throw new Error("Expected completed encrypted archive import");
    assert.equal(completed.imported, 1);
    assert.equal(harness.uploads.length, 1);
});

test("encrypted RAR bad-data response is treated as a retryable password error", async () => {
    const harness = createHarness();
    const archive = await createZip([{ filename: "OA.txt", content: "secret office action" }], "correct-password");
    const waiting = await harness.service.createImport(
        "case_test",
        "lawyer_test",
        "encrypted.zip",
        archive.toString("base64"),
    );
    const service = harness.service as any;
    const inspectArchive = service.inspectArchive.bind(service);
    service.inspectArchive = async (...args: any[]) => {
        if (args[2] === "wrong-password") {
            throw new UnrarError("ERAR_BAD_DATA", "Archive header or data are damaged");
        }
        return inspectArchive(...args);
    };

    const wrong = await harness.service.unlockImport(waiting.importId, "lawyer_test", "wrong-password");
    assert.equal(wrong.status, "password_required");
    assert.equal(harness.uploads.length, 0);

    const completed = await harness.service.unlockImport(waiting.importId, "lawyer_test", "correct-password");
    assert.equal(completed.status, "completed");
    assert.equal(harness.uploads.length, 1);
});

test("cancelling a password-waiting archive removes its temporary upload", async () => {
    const harness = createHarness();
    const archive = await createZip([{ filename: "OA.txt", content: "secret office action" }], "correct-password");
    const waiting = await harness.service.createImport(
        "case_test",
        "lawyer_test",
        "cancel.zip",
        archive.toString("base64"),
    );
    assert.equal(waiting.status, "password_required");
    const archivePath = harness.records.get(waiting.importId)?.archivePath;
    assert.ok(archivePath);

    await harness.service.cancelImport(waiting.importId, "lawyer_test");

    await assert.rejects(access(archivePath));
    assert.equal(harness.records.has(waiting.importId), false);
    assert.equal(harness.uploads.length, 0);
});
