import { qdrant, getEmbedding } from "../src/legal/rag/qdrant.service";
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

    console.log(`Ensuring collection ${collectionName} exists...`);
    try {
        await qdrant.createCollection(collectionName, {
            vectors: {
                size: 1024, // Dashscope text-embedding-v3 is exactly 1024 dims
                distance: "Cosine"
            }
        });
        console.log(`Collection ${collectionName} created.`);
    } catch (e: any) {
        if (e.message?.includes("already exists") || e.status === 409) {
            console.log(`Collection ${collectionName} already exists.`);
        } else {
            console.warn("Collection creation warning:", e.message);
        }
    }

    console.log(`Reading dataset lines from ${absolutePath}...`);
    const lines = fs.readFileSync(absolutePath, "utf-8").split("\n").filter(l => l.trim().length > 0);

    let batchPoints = [];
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
