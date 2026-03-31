import { Controller } from "@nestjs/common";
import { MessagePattern, Payload } from "@nestjs/microservices";
import { searchKnowledgeBase, qdrant } from "./legal/rag/qdrant.service";

const COLLECTION_MAP: Record<string, string> = {
    laws: "laws_collection",
    cases: "cases_collection",
    patents: "patents_collection",
};

@Controller()
export class RagInternalController {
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
        const collections = ["laws", "cases", "patents"];
        const statuses: Record<string, { status: string; docCount: number }> = {};

        for (const key of collections) {
            const collectionName = COLLECTION_MAP[key]!;
                try {
                    const info = await qdrant.getCollection(collectionName);
                    statuses[key] = {
                        status: "ok",
                        docCount: info.points_count ?? 0,
                    };
                } catch {
                    // Try to auto-create missing collection (DashScope text-embedding-v3 uses 1024 dims)
                    try {
                        await qdrant.createCollection(collectionName, {
                            vectors: { size: 1024, distance: "Cosine" }
                        });
                        statuses[key] = { status: "ok", docCount: 0 };
                    } catch (createErr) {
                        statuses[key] = { status: "unreachable", docCount: 0 };
                    }
                }
        }

        const allOk = Object.values(statuses).every(s => s.status === "ok");
        return {
            status: allOk ? "ok" : "degraded",
            collections: statuses,
        };
    }
}
