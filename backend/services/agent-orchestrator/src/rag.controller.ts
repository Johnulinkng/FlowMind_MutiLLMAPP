import { Controller, Get, Query } from "@nestjs/common";
import { searchKnowledgeBase, qdrant } from "./legal/rag/qdrant.service";

const COLLECTION_MAP: Record<string, string> = {
    laws: "laws_collection",
    cases: "cases_collection",
    patents: "patents_collection",
};

@Controller("internal/rag")
export class RagInternalController {
    @Get("search")
    async search(
        @Query("q") q: string,
        @Query("collection") collection: string = "laws"
    ) {
        if (!q?.trim()) return { error: "q is required" };
        const collectionName = COLLECTION_MAP[collection] ?? "laws_collection";
        try {
            const results = await searchKnowledgeBase(collectionName, q, 5);
            return { results, collection, query: q };
        } catch (err: any) {
            return { error: err.message, results: "" };
        }
    }

    @Get("health")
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
                statuses[key] = { status: "empty", docCount: 0 };
            }
        }

        const allOk = Object.values(statuses).every(s => s.status === "ok");
        return {
            status: allOk ? "ok" : "degraded",
            collections: statuses,
        };
    }
}
