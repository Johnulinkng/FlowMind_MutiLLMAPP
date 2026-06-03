"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EMBEDDING_DIMENSIONS = exports.EMBEDDING_MODEL = exports.qdrant = void 0;
exports.ensureVectorCollection = ensureVectorCollection;
exports.getEmbedding = getEmbedding;
exports.searchKnowledgeBase = searchKnowledgeBase;
const js_client_rest_1 = require("@qdrant/js-client-rest");
const QDRANT_URL = process.env.QDRANT_URL || "http://127.0.0.1:6333";
const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";
exports.qdrant = new js_client_rest_1.QdrantClient({ url: QDRANT_URL });
exports.EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "openai-embedding";
exports.EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 1536) || 1536;
function readVectorSize(vectors) {
    if (!vectors || typeof vectors !== "object")
        return null;
    const direct = vectors.size;
    if (typeof direct === "number")
        return direct;
    const first = Object.values(vectors)[0];
    return typeof first?.size === "number" ? first.size : null;
}
async function ensureVectorCollection(collectionName, options = {}) {
    try {
        const info = await exports.qdrant.getCollection(collectionName);
        const currentDim = readVectorSize(info?.config?.params?.vectors);
        const pointsCount = Number(info?.points_count ?? 0);
        if (currentDim === exports.EMBEDDING_DIMENSIONS) {
            return { dimension: currentDim, pointsCount, recreated: false };
        }
        if (options.recreateIfEmpty && pointsCount === 0) {
            await exports.qdrant.deleteCollection(collectionName);
            await exports.qdrant.createCollection(collectionName, {
                vectors: { size: exports.EMBEDDING_DIMENSIONS, distance: "Cosine" },
            });
            return { dimension: exports.EMBEDDING_DIMENSIONS, pointsCount: 0, recreated: true };
        }
        throw new Error(`Qdrant collection ${collectionName} dimension mismatch: expected ${exports.EMBEDDING_DIMENSIONS}, got ${currentDim ?? "unknown"}`);
    }
    catch (err) {
        const message = String(err?.message ?? err ?? "");
        const status = err?.status ?? err?.statusCode;
        if (status === 404 || message.includes("Not found") || message.includes("doesn't exist")) {
            await exports.qdrant.createCollection(collectionName, {
                vectors: { size: exports.EMBEDDING_DIMENSIONS, distance: "Cosine" },
            });
            return { dimension: exports.EMBEDDING_DIMENSIONS, pointsCount: 0, recreated: true };
        }
        throw err;
    }
}
/**
 * Request vector embeddings from our LiteLLM proxy using the platform-wide embedding contract.
 */
async function getEmbedding(text) {
    const response = await fetch(`${LITELLM_PROXY}/v1/embeddings`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${MASTER_KEY}`
        },
        body: JSON.stringify({
            model: exports.EMBEDDING_MODEL,
            input: text,
            dimensions: exports.EMBEDDING_DIMENSIONS,
            drop_params: true
        })
    });
    if (!response.ok) {
        throw new Error(`Litellm embedding failed: ${await response.text()}`);
    }
    const data = await response.json();
    return data.data[0].embedding;
}
async function searchKnowledgeBase(collectionName, query, limit = 5) {
    await ensureVectorCollection(collectionName, { recreateIfEmpty: true });
    const vector = await getEmbedding(query);
    const results = await exports.qdrant.search(collectionName, {
        vector,
        limit,
        with_payload: true
    });
    return results.map(r => r.payload?.text).join("\n\n---\n\n");
}
