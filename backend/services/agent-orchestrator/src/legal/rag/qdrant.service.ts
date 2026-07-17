import { QdrantClient } from "@qdrant/js-client-rest";

const QDRANT_URL = process.env.QDRANT_URL || "http://127.0.0.1:6333";
const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

export const qdrant = new QdrantClient({ url: QDRANT_URL, checkCompatibility: false });
export const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "openai-embedding";
export const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 1536) || 1536;

function readVectorSize(vectors: unknown): number | null {
    if (!vectors || typeof vectors !== "object") return null;
    const direct = (vectors as { size?: unknown }).size;
    if (typeof direct === "number") return direct;

    const first = Object.values(vectors as Record<string, any>)[0];
    return typeof first?.size === "number" ? first.size : null;
}

export async function ensureVectorCollection(
    collectionName: string,
    options: { recreateIfEmpty?: boolean } = {}
): Promise<{ dimension: number; pointsCount: number; recreated: boolean }> {
    try {
        const info: any = await qdrant.getCollection(collectionName);
        const currentDim = readVectorSize(info?.config?.params?.vectors);
        const pointsCount = Number(info?.points_count ?? 0);

        if (currentDim === EMBEDDING_DIMENSIONS) {
            return { dimension: currentDim, pointsCount, recreated: false };
        }

        if (options.recreateIfEmpty && pointsCount === 0) {
            await qdrant.deleteCollection(collectionName);
            await qdrant.createCollection(collectionName, {
                vectors: { size: EMBEDDING_DIMENSIONS, distance: "Cosine" },
            });
            return { dimension: EMBEDDING_DIMENSIONS, pointsCount: 0, recreated: true };
        }

        throw new Error(
            `Qdrant collection ${collectionName} dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${currentDim ?? "unknown"}`
        );
    } catch (err: any) {
        const message = String(err?.message ?? err ?? "");
        const status = err?.status ?? err?.statusCode;
        if (status === 404 || message.includes("Not found") || message.includes("doesn't exist")) {
            await qdrant.createCollection(collectionName, {
                vectors: { size: EMBEDDING_DIMENSIONS, distance: "Cosine" },
            });
            return { dimension: EMBEDDING_DIMENSIONS, pointsCount: 0, recreated: true };
        }
        throw err;
    }
}

/**
 * Request vector embeddings from our LiteLLM proxy using the platform-wide embedding contract.
 */
export async function getEmbedding(text: string): Promise<number[]> {
    const response = await fetch(`${LITELLM_PROXY}/v1/embeddings`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${MASTER_KEY}`
        },
        body: JSON.stringify({
            model: EMBEDDING_MODEL,
            input: text,
            encoding_format: "float",
            extra_body: { dimensions: EMBEDDING_DIMENSIONS },
            drop_params: true
        })
    });

    if (!response.ok) {
        throw new Error(`Litellm embedding failed: ${await response.text()}`);
    }

    const data = await response.json();
    return data.data[0].embedding;
}

export async function searchKnowledgeBase(collectionName: string, query: string, limit = 5) {
    const result = await searchKnowledgeBaseWithEvidence(collectionName, query, limit);
    return result.hits.map(hit => hit.text).join("\n\n---\n\n");
}

export async function searchKnowledgeBaseWithEvidence(collectionName: string, query: string, limit = 5) {
    const collection = await ensureVectorCollection(collectionName, { recreateIfEmpty: true });
    const vector = await getEmbedding(query);

    const results = await qdrant.search(collectionName, {
        vector,
        limit,
        with_payload: true
    });

    return {
        collection: collectionName,
        pointsCount: collection.pointsCount,
        hits: results
            .map(result => ({
                id: String(result.id),
                score: Number(result.score || 0),
                text: String(result.payload?.text || "").trim(),
                source: String(result.payload?.source || result.payload?.document || result.payload?.title || "").trim(),
                version: String(result.payload?.version || result.payload?.effective_date || result.payload?.updated_at || "").trim(),
                locator: String(result.payload?.locator || result.payload?.article || result.payload?.paragraph || "").trim(),
            }))
            .filter(hit => hit.text),
    };
}
