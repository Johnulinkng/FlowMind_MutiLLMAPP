import { BadRequestException, Injectable, NotFoundException, type OnApplicationBootstrap } from "@nestjs/common";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, type Entry } from "@zip.js/zip.js";
import { createExtractorFromData, UnrarError, type FileHeader } from "node-unrar-js";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { StoreService, type StoredArchiveImport } from "../storage/store.service";
import { DocumentsService } from "./documents.service";

const MAX_ARCHIVE_BYTES = 30 * 1024 * 1024;
const MAX_ENTRY_BYTES = 35 * 1024 * 1024;
const MAX_TOTAL_UNPACKED_BYTES = 120 * 1024 * 1024;
const MAX_ARCHIVE_FILES = 100;
const MAX_COMPRESSION_RATIO = 250;
const IMPORT_TTL_MS = 60 * 60 * 1000;
const SUPPORTED_ENTRY_EXTENSIONS = new Set([
    ".pdf", ".doc", ".docx", ".txt", ".md", ".csv", ".xml",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif", ".tiff", ".bmp",
]);

type ArchiveEntry = {
    filename: string;
    sizeBytes: number;
    compressedBytes: number;
    encrypted: boolean;
    supported: boolean;
};

type ExtractedArchiveFile = {
    filename: string;
    content: Uint8Array;
};

type ArchiveImportResult = {
    filename: string;
    status: "imported" | "skipped" | "failed";
    documentId?: string;
    deduplicated?: boolean;
    message?: string;
};

function archiveTypeFromFilename(filename: string): "zip" | "rar" {
    const extension = path.extname(filename).toLowerCase();
    if (extension === ".zip") return "zip";
    if (extension === ".rar") return "rar";
    throw new BadRequestException("Only ZIP and RAR archives are supported");
}

function exactArrayBuffer(buffer: Buffer): ArrayBuffer {
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

function hasArchiveSignature(buffer: Buffer, archiveType: "zip" | "rar"): boolean {
    if (archiveType === "zip") {
        return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && [0x03, 0x05, 0x07].includes(buffer[2]!) && [0x04, 0x06, 0x08].includes(buffer[3]!);
    }
    return (buffer.length >= 7 && buffer.subarray(0, 7).equals(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]))) ||
        (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])));
}

function safeArchiveFilename(raw: string): string {
    const normalized = raw.replaceAll("\\", "/").replaceAll("\0", "").trim();
    const segments = normalized.split("/").filter(Boolean);
    if (!normalized || normalized.startsWith("/") || normalized.includes(":") || segments.some((segment) => segment === "..")) {
        throw new BadRequestException("Archive contains an unsafe file path");
    }
    const filename = segments.join("/");
    return Array.from(filename).slice(0, 240).join("");
}

function shouldIgnoreEntry(filename: string): boolean {
    const normalized = filename.replaceAll("\\", "/");
    return normalized.startsWith("__MACOSX/") || normalized.endsWith("/.DS_Store") || normalized === ".DS_Store";
}

function validateEntries(entries: ArchiveEntry[]): void {
    if (entries.length === 0) throw new BadRequestException("Archive does not contain any files");
    if (entries.length > MAX_ARCHIVE_FILES) throw new BadRequestException(`Archive contains more than ${MAX_ARCHIVE_FILES} files`);
    let totalBytes = 0;
    const names = new Set<string>();
    for (const entry of entries) {
        const normalizedName = entry.filename.toLocaleLowerCase("en-US");
        if (names.has(normalizedName)) throw new BadRequestException(`Archive contains an ambiguous duplicate path: ${entry.filename}`);
        names.add(normalizedName);
        if (entry.sizeBytes > MAX_ENTRY_BYTES) throw new BadRequestException(`Archive entry exceeds 35MB: ${entry.filename}`);
        totalBytes += entry.sizeBytes;
        if (entry.compressedBytes > 0 && entry.sizeBytes / entry.compressedBytes > MAX_COMPRESSION_RATIO) {
            throw new BadRequestException(`Archive entry has an unsafe compression ratio: ${entry.filename}`);
        }
    }
    if (totalBytes > MAX_TOTAL_UNPACKED_BYTES) throw new BadRequestException("Archive expands beyond the 120MB safety limit");
    if (!entries.some((entry) => entry.supported)) throw new BadRequestException("Archive does not contain a supported document or image");
}

function validateExtractedFiles(files: ExtractedArchiveFile[]): void {
    let totalBytes = 0;
    for (const file of files) {
        if (file.content.byteLength > MAX_ENTRY_BYTES) throw new BadRequestException(`Extracted file exceeds 35MB: ${file.filename}`);
        totalBytes += file.content.byteLength;
    }
    if (totalBytes > MAX_TOTAL_UNPACKED_BYTES) throw new BadRequestException("Archive expands beyond the 120MB safety limit");
}

function isPasswordError(error: unknown, passwordAttempt = false): boolean {
    if (error instanceof UnrarError) {
        return error.reason === "ERAR_MISSING_PASSWORD" ||
            error.reason === "ERAR_BAD_PASSWORD" ||
            (passwordAttempt && error.reason === "ERAR_BAD_DATA");
    }
    const code = String((error as any)?.code || "").toUpperCase();
    const message = String((error as any)?.message || "").toUpperCase();
    return code.includes("PASSWORD") || message.includes("PASSWORD");
}

@Injectable()
export class ArchiveImportService implements OnApplicationBootstrap {
    private readonly archiveDir = path.join(process.cwd(), "uploads", "archive-imports");

    constructor(
        private readonly store: StoreService,
        private readonly documentsService: DocumentsService,
    ) {}

    async onApplicationBootstrap() {
        await this.cleanupExpiredArchives().catch((error: any) => {
            console.warn(`[ArchiveImport] Temporary archive cleanup failed: ${error?.message || error}`);
        });
    }

    private async cleanupExpiredArchives() {
        await fs.mkdir(this.archiveDir, { recursive: true });
        const cutoff = Date.now() - IMPORT_TTL_MS;
        const entries = await fs.readdir(this.archiveDir, { withFileTypes: true });
        await Promise.all(entries.filter((entry) => entry.isFile()).map(async (entry) => {
            const filePath = path.join(this.archiveDir, entry.name);
            const stats = await fs.stat(filePath).catch(() => null);
            if (stats && stats.mtimeMs < cutoff) await fs.rm(filePath, { force: true });
        }));
        await this.store.archiveImports.deleteMany({ expiresAt: { $lt: new Date() } });
    }

    private createId() {
        return `archive_${crypto.randomUUID().replaceAll("-", "")}`;
    }

    private async inspectZip(buffer: Buffer): Promise<ArchiveEntry[]> {
        const reader = new ZipReader(new Uint8ArrayReader(buffer), { checkAmbiguity: true });
        try {
            const entries = await reader.getEntries({ checkAmbiguity: true });
            return entries
                .filter((entry) => !entry.directory && !shouldIgnoreEntry(entry.filename))
                .map((entry) => {
                    const filename = safeArchiveFilename(entry.filename);
                    return {
                        filename,
                        sizeBytes: Number(entry.uncompressedSize || 0),
                        compressedBytes: Number(entry.compressedSize || 0),
                        encrypted: entry.encrypted === true,
                        supported: SUPPORTED_ENTRY_EXTENSIONS.has(path.extname(filename).toLowerCase()),
                    };
                });
        } finally {
            await reader.close().catch(() => {});
        }
    }

    private async inspectRar(buffer: Buffer, password?: string): Promise<ArchiveEntry[]> {
        const extractor = await createExtractorFromData({ data: exactArrayBuffer(buffer), ...(password ? { password } : {}) });
        const fileList = extractor.getFileList();
        return [...fileList.fileHeaders]
            .filter((entry) => !entry.flags.directory && !shouldIgnoreEntry(entry.name))
            .map((entry) => {
                const filename = safeArchiveFilename(entry.name);
                return {
                    filename,
                    sizeBytes: Number(entry.unpSize || 0),
                    compressedBytes: Number(entry.packSize || 0),
                    encrypted: entry.flags.encrypted === true || fileList.arcHeader.flags.headerEncrypted === true,
                    supported: SUPPORTED_ENTRY_EXTENSIONS.has(path.extname(filename).toLowerCase()),
                };
            });
    }

    private async inspectArchive(buffer: Buffer, archiveType: "zip" | "rar", password?: string): Promise<ArchiveEntry[]> {
        const entries = archiveType === "zip" ? await this.inspectZip(buffer) : await this.inspectRar(buffer, password);
        validateEntries(entries);
        return entries;
    }

    private async extractZip(buffer: Buffer, password?: string): Promise<ExtractedArchiveFile[]> {
        const reader = new ZipReader(new Uint8ArrayReader(buffer), { password, checkAmbiguity: true, checkSignature: true });
        try {
            const entries = await reader.getEntries({ checkAmbiguity: true });
            const files: ExtractedArchiveFile[] = [];
            for (const entry of entries) {
                if (entry.directory || shouldIgnoreEntry(entry.filename)) continue;
                const filename = safeArchiveFilename(entry.filename);
                if (!SUPPORTED_ENTRY_EXTENSIONS.has(path.extname(filename).toLowerCase())) continue;
                const data = await (entry as Entry & { getData: (writer: Uint8ArrayWriter, options?: Record<string, unknown>) => Promise<Uint8Array> })
                    .getData(new Uint8ArrayWriter(), { password, checkSignature: true, checkAmbiguity: true });
                files.push({ filename, content: data });
            }
            return files;
        } finally {
            await reader.close().catch(() => {});
        }
    }

    private async extractRar(buffer: Buffer, password?: string): Promise<ExtractedArchiveFile[]> {
        const extractor = await createExtractorFromData({ data: exactArrayBuffer(buffer), ...(password ? { password } : {}) });
        const extracted = extractor.extract({
            password,
            files: (header: FileHeader) =>
                !header.flags.directory &&
                !shouldIgnoreEntry(header.name) &&
                SUPPORTED_ENTRY_EXTENSIONS.has(path.extname(header.name).toLowerCase()),
        });
        const files: ExtractedArchiveFile[] = [];
        for (const file of extracted.files) {
            if (!file.extraction) continue;
            files.push({ filename: safeArchiveFilename(file.fileHeader.name), content: file.extraction });
        }
        return files;
    }

    private async importExtractedFiles(record: StoredArchiveImport, buffer: Buffer, password?: string) {
        let files: ExtractedArchiveFile[];
        try {
            files = record.archiveType === "zip"
                ? await this.extractZip(buffer, password)
                : await this.extractRar(buffer, password);
        } catch (error) {
            const passwordExpected = Boolean(password) && record.entries.some((entry) => entry.encrypted);
            if (isPasswordError(error, passwordExpected)) {
                await this.store.archiveImports.updateOne(
                    { id: record.id },
                    { $set: { status: "password_required", error: "密码不正确，请重新输入", updatedAt: new Date().toISOString() } }
                );
                return { status: "password_required" as const, importId: record.id, error: "密码不正确，请重新输入", entries: record.entries };
            }
            throw error;
        }
        validateExtractedFiles(files);

        const results: ArchiveImportResult[] = [];
        const supportedEntryNames = new Set(files.map((file) => file.filename));
        for (const entry of record.entries) {
            if (!entry.supported) results.push({ filename: entry.filename, status: "skipped", message: "不支持的文件类型" });
            else if (!supportedEntryNames.has(entry.filename)) results.push({ filename: entry.filename, status: "failed", message: "压缩包中未读取到该文件" });
        }
        for (const file of files) {
            try {
                const document = await this.documentsService.uploadDocumentBase64(
                    record.caseId,
                    record.lawyerId,
                    file.filename,
                    Buffer.from(file.content).toString("base64"),
                    "agent_read",
                    { autoArchive: record.autoArchive === true },
                );
                results.push({
                    filename: file.filename,
                    status: "imported",
                    documentId: document.id,
                    deduplicated: document.deduplicated === true,
                    message: document.deduplicated === true ? "案件内重复文件，已复用原记录" : undefined,
                });
            } catch (error: any) {
                results.push({ filename: file.filename, status: "failed", message: error?.message || "导入失败" });
            }
        }

        const now = new Date().toISOString();
        await this.store.archiveImports.updateOne(
            { id: record.id },
            { $set: { status: "completed", updatedAt: now }, $unset: { error: "" } }
        );
        await fs.rm(record.archivePath, { force: true }).catch(() => {});
        return {
            status: "completed" as const,
            importId: record.id,
            results,
            imported: results.filter((item) => item.status === "imported").length,
            skipped: results.filter((item) => item.status === "skipped").length,
            failed: results.filter((item) => item.status === "failed").length,
        };
    }

    async createImport(caseId: string, lawyerId: string, filename: string, base64Content: string, autoArchive = false) {
        const targetCase = await this.store.cases.findOne({ id: caseId, lawyerId });
        if (!targetCase && !(autoArchive && caseId.startsWith("temp_import_"))) {
            throw new NotFoundException("Case not found");
        }
        const archiveType = archiveTypeFromFilename(filename);
        const buffer = Buffer.from(base64Content, "base64");
        if (buffer.length === 0) throw new BadRequestException("Archive is empty");
        if (buffer.length > MAX_ARCHIVE_BYTES) throw new BadRequestException("Archive exceeds the 30MB upload limit");
        if (!hasArchiveSignature(buffer, archiveType)) throw new BadRequestException(`File content is not a valid ${archiveType.toUpperCase()} archive`);

        await this.cleanupExpiredArchives();
        const id = this.createId();
        const archivePath = path.join(this.archiveDir, `${id}.${archiveType}`);
        await fs.writeFile(archivePath, buffer);

        let recordInserted = false;
        try {
            let entries: ArchiveEntry[];
            try {
                entries = await this.inspectArchive(buffer, archiveType);
            } catch (error) {
                if (!isPasswordError(error)) throw error;
                entries = [];
            }
            const passwordRequired = entries.length === 0 || entries.some((entry) => entry.encrypted);
            const now = new Date().toISOString();
            const record: StoredArchiveImport = {
                id,
                caseId,
                lawyerId,
                filename,
                archiveType,
                archivePath,
                status: passwordRequired ? "password_required" : "extracting",
                entries: entries.map(({ filename: entryFilename, sizeBytes, encrypted, supported }) => ({ filename: entryFilename, sizeBytes, encrypted, supported })),
                createdAt: now,
                updatedAt: now,
                expiresAt: new Date(Date.now() + IMPORT_TTL_MS),
                autoArchive,
            };
            await this.store.archiveImports.insertOne(record);
            recordInserted = true;
            if (passwordRequired) return { status: "password_required" as const, importId: id, entries: record.entries };
            return await this.importExtractedFiles(record, buffer);
        } catch (error) {
            await fs.rm(archivePath, { force: true }).catch(() => {});
            if (recordInserted) await this.store.archiveImports.deleteOne({ id, lawyerId }).catch(() => {});
            throw error;
        }
    }

    async unlockImport(importId: string, lawyerId: string, password: string) {
        const record = await this.store.archiveImports.findOne({ id: importId, lawyerId });
        if (!record) throw new NotFoundException("Archive import not found or expired");
        const normalizedPassword = String(password || "");
        if (!normalizedPassword) throw new BadRequestException("Password is required");
        const buffer = await fs.readFile(record.archivePath).catch(() => null);
        if (!buffer) throw new NotFoundException("Archive upload has expired");

        try {
            const entries = await this.inspectArchive(buffer, record.archiveType, normalizedPassword);
            const updatedEntries = entries.map(({ filename, sizeBytes, encrypted, supported }) => ({ filename, sizeBytes, encrypted, supported }));
            const updatedRecord = { ...record, entries: updatedEntries, status: "extracting" as const, updatedAt: new Date().toISOString() };
            await this.store.archiveImports.updateOne(
                { id: importId, lawyerId },
                { $set: { entries: updatedEntries, status: "extracting", updatedAt: updatedRecord.updatedAt }, $unset: { error: "" } }
            );
            return await this.importExtractedFiles(updatedRecord, buffer, normalizedPassword);
        } catch (error) {
            if (isPasswordError(error, record.status === "password_required")) {
                await this.store.archiveImports.updateOne(
                    { id: importId, lawyerId },
                    { $set: { status: "password_required", error: "密码不正确，请重新输入", updatedAt: new Date().toISOString() } }
                );
                return { status: "password_required" as const, importId, error: "密码不正确，请重新输入", entries: record.entries };
            }
            await this.store.archiveImports.updateOne(
                { id: importId, lawyerId },
                { $set: { status: "failed", error: error instanceof Error ? error.message : "压缩包解压失败", updatedAt: new Date().toISOString() } }
            );
            throw error;
        }
    }

    async cancelImport(importId: string, lawyerId: string) {
        const record = await this.store.archiveImports.findOne({ id: importId, lawyerId });
        if (!record) return { ok: true };
        await fs.rm(record.archivePath, { force: true }).catch(() => {});
        await this.store.archiveImports.deleteOne({ id: importId, lawyerId });
        return { ok: true };
    }
}
