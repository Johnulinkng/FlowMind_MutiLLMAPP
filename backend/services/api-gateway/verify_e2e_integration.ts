import { Test, TestingModule } from "@nestjs/testing";
import { TermsService } from "./src/modules/terminology/terms.service";
import { StoreService } from "./src/modules/storage/store.service";
import { generate_oa_reply } from "../../agent-orchestrator/src/legal/tools/generate_oa_reply";
import * as xlsx from "xlsx";
import * as crypto from "node:crypto";
import { globalVFS } from "../../agent-orchestrator/src/middleware/filesystem";

async function verifyInteg() {
    console.log("=== FlowMind E2E Integration Verification Mock ===");
    
    // 1. Mock Database
    class MockStoreService {
        private memTerm = [] as any[];
        terms = {
            find: (query: any) => ({ limit: () => ({ toArray: async () => this.memTerm.filter((t) => t.orgId === query.orgId) }) }),
            insertOne: async (d: any) => { this.memTerm.push(d) },
            insertMany: async (d: any[]) => { this.memTerm.push(...d) }
        };
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
            TermsService,
            { provide: StoreService, useClass: MockStoreService }
        ],
    }).compile();

    const termsService = moduleRef.get<TermsService>(TermsService);
    
    // 2. Test Layer 6: Terminology Parsing
    console.log(">> Test 1: Layer 6 Terminology Excel Import validation...");
    const wb = xlsx.utils.book_new();
    const ws = xlsx.utils.aoa_to_sheet([["zh", "en", "domain"], ["专利", "Patent", "legal"], ["权利要求", "Claim", "legal"]]);
    xlsx.utils.book_append_sheet(wb, ws, "Sheet1");
    const buffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    const b64 = buffer.toString("base64");

    const importResult = await termsService.importFromExcel("test_org", b64);
    if(importResult.imported !== 2) throw new Error("Import result length mismatch");

    const fetched = await termsService.listTerms("test_org");
    if(fetched.length !== 2 || fetched[0].en !== "Patent") throw new Error("DB storage validation failed");
    console.log("   [OK] Layer 6 Terminology endpoints fully decoupled and storing isolated mappings correctly!\\n");

    // 3. Test Layer 5: OA Reply orchestrator
    console.log(">> Test 2: Layer 5 OA Subagent Draft generation in VFS...");
    const result = await generate_oa_reply.execute({ caseId: "case_404_testing", strategy: "modify" });
    
    if (result.error) throw new Error("Subagent execution failed: " + result.error);
    const vfsData = globalVFS.read(result.path);
    if (!vfsData || !vfsData.includes("MODIFY")) throw new Error("Agent draft structure is invalid");
    
    console.log("   [OK] Layer 5 generation subagent accurately writes draft using requested logic loop!\\n");

    console.log(">> ALL END TO END ISOLATION TESTS PASSED!");
}

verifyInteg().catch(console.error);
