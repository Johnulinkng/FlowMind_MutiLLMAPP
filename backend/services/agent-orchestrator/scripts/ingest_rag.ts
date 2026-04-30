import { qdrant, getEmbedding, ensureVectorCollection, EMBEDDING_DIMENSIONS } from "../src/legal/rag/qdrant.service";
import * as fs from "fs";
import * as path from "path";

/**
 * Script usage: 
 * npx ts-node scripts/ingest_rag.ts <collection_name> <jsonl_file_path>
 */
async function ingest() {
    const [, , collectionName, filePath] = process.argv;

    if (!collectionName || !filePath) {
        console.error("Usage: npx ts-node ingest_rag.ts <collectionName> <jsonlFilePath>");
        process.exit(1);
    }

    const absolutePath = path.resolve(process.cwd(), filePath);
    if (!fs.existsSync(absolutePath)) {
        console.error(`File not found: ${absolutePath}`);
        process.exit(1);
    }

    console.log(`Ensuring collection ${collectionName} exists (${EMBEDDING_DIMENSIONS} dims)...`);
    try {
        const ensured = await ensureVectorCollection(collectionName, { recreateIfEmpty: true });
        console.log(`Collection ${collectionName} ready. dim=${ensured.dimension}, points=${ensured.pointsCount}${ensured.recreated ? " (recreated)" : ""}`);
    } catch (e: any) {
        console.error("Collection preflight failed:", e.message);
        process.exit(1);
    }

    console.log(`Reading dataset lines from ${absolutePath}...`);
    const lines = fs.readFileSync(absolutePath, "utf-8").split("\n").filter(l => l.trim().length > 0);

    let batchPoints: any[] = [];
    let batchIdOffset = Date.now(); // random seed id

    for (let i = 0; i < lines.length; i++) {
        try {
            const data = JSON.parse(lines[i]);
            // The text to embed (e.g., merging title and article text for context)
            const textToEmbed = data.text || data.content || JSON.stringify(data);
            if (!textToEmbed) continue;

            console.log(`Embedding document ${i + 1}/${lines.length}...`);
            const vector = await getEmbedding(textToEmbed);

            batchPoints.push({
                id: batchIdOffset + i,
                vector: vector,
                payload: {
                    text: textToEmbed,
                    source: data.source || "Chinese-Laws",
                    metadata: data
                }
            });

            // flush batch
            if (batchPoints.length >= 10 || i === lines.length - 1) {
                process.stdout.write(`Upserting batch to Qdrant... `);
                await qdrant.upsert(collectionName, {
                    wait: true,
                    points: batchPoints
                });
                console.log("Done.");
                batchPoints = []; // reset
            }

        } catch (err) {
            console.error(`Error processing line ${i + 1}:`, err);
        }
    }

    console.log("✅ Ingestion complete.");
}

ingest().catch(e => {
    console.error("Fatal:", e);
    process.exit(1);
});
