import { Controller } from "@nestjs/common";
import { MessagePattern, Payload } from "@nestjs/microservices";
import { EMBEDDING_DIMENSIONS, ensureVectorCollection, searchKnowledgeBase, qdrant } from "./legal/rag/qdrant.service";

const COLLECTION_MAP: Record<string, string> = {
    laws: "laws_collection",
    cases: "cases_collection",
    patents: "patents_collection",
};

@Controller()
export class RagInternalController {
    private cachedHealth: any = null;
    private cachedHealthTime = 0;
    private isCachedHealthOk = false;

    @MessagePattern("rag.search")
    async search(@Payload() data: { q: string, collection?: string }) {
        const q = data.q;
        const collection = data.collection || "laws";
        if (!q?.trim()) return { error: "q is required" };
        
        const collectionName = COLLECTION_MAP[collection] ?? "laws_collection";
        try {
            const results = await searchKnowledgeBase(collectionName, q, 5);
            return { results, collection, query: q };
        } catch (err: any) {
            return { error: err.message, results: "" };
        }
    }

    @MessagePattern("rag.health")
    async health() {
        const now = Date.now();
        const ttl = this.isCachedHealthOk ? 15000 : 3000;
        if (this.cachedHealth && (now - this.cachedHealthTime < ttl)) {
            return this.cachedHealth;
        }

        const collections = ["laws", "cases", "patents"];
        const statuses: Record<string, { status: string; docCount: number; dimension: number | null; recreated?: boolean }> = {};

        await Promise.allSettled(
            collections.map(async (key) => {
                const collectionName = COLLECTION_MAP[key]!;
                try {
                    const ensured = await ensureVectorCollection(collectionName, { recreateIfEmpty: true });
                    const info = await qdrant.getCollection(collectionName);
                    statuses[key] = {
                        status: "ok",
                        docCount: info.points_count ?? 0,
                        dimension: ensured.dimension,
                        recreated: ensured.recreated,
                    };
                } catch {
                    statuses[key] = { status: "unreachable", docCount: 0, dimension: null };
                }
            })
        );

        const allOk = Object.values(statuses).every(s => s.status === "ok");
        const result = {
            status: allOk ? "ok" : "degraded",
            embedding: {
                dimensions: EMBEDDING_DIMENSIONS,
            },
            collections: statuses,
        };

        this.cachedHealth = result;
        this.cachedHealthTime = now;
        this.isCachedHealthOk = allOk;
        return result;
    }
}
