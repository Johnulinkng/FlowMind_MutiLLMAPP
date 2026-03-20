import { QdrantClient } from "@qdrant/js-client-rest";

const QDRANT_URL = process.env.QDRANT_URL || "http://127.0.0.1:6333";
const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

export const qdrant = new QdrantClient({ url: QDRANT_URL });

/**
 * Request vector embeddings from our Litellm Proxy (which invokes dashscope/text-embedding-v3)
 */
export async function getEmbedding(text: string): Promise<number[]> {
    const response = await fetch(`${LITELLM_PROXY}/v1/embeddings`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${MASTER_KEY}`
        },
        body: JSON.stringify({
            model: "dashscope/text-embedding-v3",
            input: text
        })
    });

    if (!response.ok) {
        throw new Error(`Litellm embedding failed: ${await response.text()}`);
    }

    const data = await response.json();
    return data.data[0].embedding;
}

export async function searchKnowledgeBase(collectionName: string, query: string, limit = 5) {
    const vector = await getEmbedding(query);

    const results = await qdrant.search(collectionName, {
        vector,
        limit,
        with_payload: true
    });

    return results.map(r => r.payload?.text).join("\n\n---\n\n");
}
