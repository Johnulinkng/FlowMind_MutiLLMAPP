/**
 * Qdrant Data Ingestion Script for Chinese Laws
 * 
 * Usage:
 * npx tsx scripts/ingest_chinese_laws.ts <path_to_jsonl_or_text_file>
 * 
 * Environment Variables Required:
 * - QDRANT_URL (default: http://localhost:6333)
 * - LITELLM_PROXY_BASE_URL (default: http://localhost:4000)
 * - LITELLM_MASTER_KEY
 */

import { QdrantClient } from "@qdrant/js-client-rest";
import * as fs from "node:fs";
import * as readline from "node:readline";
import * as crypto from "node:crypto";
import { config } from "dotenv";
config({ path: "./backend/services/api-gateway/.env" }); // Try to load backend env if exists

const QDRANT_URL = process.env.QDRANT_URL || "http://localhost:6333";
const LITELLM_URL = process.env.LITELLM_PROXY_BASE_URL || "http://localhost:4000";
const LITELLM_KEY = process.env.LITELLM_MASTER_KEY;
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "openai-embedding";
const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 1536) || 1536;
const COLLECTION_NAME = "laws_collection";
const BATCH_SIZE = 50;

if (!LITELLM_KEY) {
    console.error("❌ Error: LITELLM_MASTER_KEY environment variable is missing.");
    process.exit(1);
}

const client = new QdrantClient({ url: QDRANT_URL });

function readVectorSize(vectors: unknown): number | null {
    if (!vectors || typeof vectors !== "object") return null;
    const direct = (vectors as { size?: unknown }).size;
    if (typeof direct === "number") return direct;
    const first = Object.values(vectors as Record<string, any>)[0];
    return typeof first?.size === "number" ? first.size : null;
}

async function createLawsCollection() {
    await client.createCollection(COLLECTION_NAME, {
        vectors: {
            size: EMBEDDING_DIMENSIONS,
            distance: "Cosine",
            on_disk: true
        },
        hnsw_config: {
            on_disk: true
        },
        optimizers_config: {
            default_segment_number: 2
        }
    });
}

async function getEmbeddings(texts: string[]): Promise<number[][]> {
    const res = await fetch(`${LITELLM_URL}/v1/embeddings`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${LITELLM_KEY}`
        },
        body: JSON.stringify({
            model: EMBEDDING_MODEL,
            input: texts,
            encoding_format: "float",
            extra_body: { dimensions: EMBEDDING_DIMENSIONS },
            drop_params: true
        })
    });

    if (!res.ok) {
        throw new Error(`LiteLLM Error: ${res.statusText} - ${await res.text()}`);
    }

    const json = await res.json();
    // Reorder just in case
    json.data.sort((a: any, b: any) => a.index - b.index);
    const firstDim = Array.isArray(json.data?.[0]?.embedding) ? json.data[0].embedding.length : 0;
    if (firstDim !== EMBEDDING_DIMENSIONS) {
        throw new Error(`Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${firstDim}`);
    }
    return json.data.map((d: any) => d.embedding);
}

async function ingest(filePath: string) {
    console.log(`🚀 Starting ingestion from ${filePath}...`);

    // Ensure Collection exists
    const exists = await client.getCollections();
    if (!exists.collections.find(c => c.name === COLLECTION_NAME)) {
        console.log(`📦 Creating collection ${COLLECTION_NAME} (${EMBEDDING_DIMENSIONS} dims)...`);
        await createLawsCollection();
    } else {
        const info: any = await client.getCollection(COLLECTION_NAME);
        const currentDim = readVectorSize(info?.config?.params?.vectors);
        const pointsCount = Number(info?.points_count ?? 0);
        if (currentDim !== EMBEDDING_DIMENSIONS) {
            if (pointsCount === 0) {
                console.log(`♻️ Resetting empty ${COLLECTION_NAME}: ${currentDim} -> ${EMBEDDING_DIMENSIONS} dims`);
                await client.deleteCollection(COLLECTION_NAME);
                await createLawsCollection();
            } else {
                throw new Error(`Collection ${COLLECTION_NAME} has ${currentDim} dims with ${pointsCount} points; reindex into a 1536-dim collection before ingesting.`);
            }
        }
    }

    const fileStream = fs.createReadStream(filePath);
    const rl = readline.createInterface({
        input: fileStream,
        crlfDelay: Infinity
    });

    let batchTexts: string[] = [];
    let batchIds: string[] = [];
    let batchPayloads: any[] = [];
    let totalProcessed = 0;

    for await (const line of rl) {
        if (!line.trim()) continue;

        let content = line.trim();
        let payload: any = { source: "Chinese-Laws" };

        // Attempt to parse JSONL if it's formatted that way
        if (line.trim().startsWith("{") && line.trim().endsWith("}")) {
            try {
                const parsed = JSON.parse(line);
                content = parsed.content || parsed.text || line;
                payload = { ...parsed, source: "Chinese-Laws" };
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
            } catch (e) {
                // Fallback to plain text
            }
        }

        payload.text = content;

        // Generate a deterministic UUID based on the text 
        const id = crypto.createHash("md5").update(content).digest("hex");
        const uuidId = `${id.substring(0, 8)}-${id.substring(8, 12)}-4${id.substring(13, 16)}-a${id.substring(17, 20)}-${id.substring(20, 32)}`;

        batchTexts.push(content);
        batchIds.push(uuidId);
        batchPayloads.push(payload);

        if (batchTexts.length >= BATCH_SIZE) {
            await flushBatch(batchTexts, batchIds, batchPayloads);
            totalProcessed += batchTexts.length;
            batchTexts = [];
            batchIds = [];
            batchPayloads = [];
        }
    }

    // Flush remainder
    if (batchTexts.length > 0) {
        await flushBatch(batchTexts, batchIds, batchPayloads);
        totalProcessed += batchTexts.length;
    }

    console.log(`✅ Ingestion complete! Processed ${totalProcessed} total clauses.`);
}

async function flushBatch(texts: string[], ids: string[], payloads: any[]) {
    try {
        console.log(`📡 Fetching embeddings for batch of ${texts.length}...`);
        const embeddings = await getEmbeddings(texts);

        const points = ids.map((id, index) => ({
            id: id,
            vector: embeddings[index],
            payload: payloads[index]
        }));

        console.log(`💾 Upserting points into Qdrant...`);
        await client.upsert(COLLECTION_NAME, {
            wait: true,
            points: points
        });

    } catch (err: any) {
        console.error(`❌ Failed to process batch:`, err.message);
    }
}

const argTarget = process.argv[2];
if (!argTarget) {
    console.error("Usage: npx tsx scripts/ingest_chinese_laws.ts <path_to_data_file_or_directory>");
    process.exit(1);
}

async function run(target: string) {
    if (fs.statSync(target).isDirectory()) {
        console.log(`📂 Target is a directory. Reading all text files...`);
        const files = fs.readdirSync(target).filter(f => f.endsWith('.txt') || f.endsWith('.jsonl'));
        for (const file of files) {
            await ingest(`${target}/${file}`);
        }
    } else {
        await ingest(target);
    }
}

run(argTarget).catch(console.error);
