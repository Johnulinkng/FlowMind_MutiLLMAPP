import { TermsService } from "./src/modules/terminology/terms.service";
import * as xlsx from "xlsx";
import * as crypto from "node:crypto";

async function verifyTermsModule() {
    console.log("=== End to End Verification Setup ===");
    
    // Polyfill StoreService
    class MockStore {
        termsData: any[] = [];
        terms = {
            find: (query: any) => ({
                limit: () => ({
                    toArray: async () => this.termsData.filter(d => d.orgId === query.orgId)
                })
            }),
            insertOne: async (doc: any) => { this.termsData.push(doc); },
            insertMany: async (docs: any[]) => { this.termsData.push(...docs); },
        };
    }
    
    const store = new MockStore() as any;
    const service = new TermsService(store);
    
    // Create an Excel Sheet mock
    console.log("[1] Generating terminology payload (XLSX Base64)...");
    const wb = xlsx.utils.book_new();
    const ws = xlsx.utils.aoa_to_sheet([["zh", "en", "domain"], ["实施例", "Embodiment", "legal"]]);
    xlsx.utils.book_append_sheet(wb, ws, "Sheet1");
    const buffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    const b64 = buffer.toString("base64");

    // Perform Import
    console.log("[2] Emulating Layer 6 API Import...");
    const result = await service.importFromExcel("tenant_A", b64);
    if(result.imported !== 1) throw new Error("Import count mismatch!");
    
    // Perform List
    console.log("[3] Emulating Layer 6 Validated Fetch...");
    const list = await service.listTerms("tenant_A");
    if(list.length !== 1 || list[0].zh !== "实施例") throw new Error("Data corruption during fetch");
    
    // Add manual
    await service.addTerm("tenant_A", { zh: "权利要求", en: "Claims", domain: "patent" });
    const list2 = await service.listTerms("tenant_A");
    if(list2.length !== 2) throw new Error("Add term failed");
    
    // Ensure tenant B gets none
    const listB = await service.listTerms("tenant_B");
    if(listB.length !== 0) throw new Error("Tenant isolation failed!");
    
    console.log(">> INTEGRATION TESTS PASSED FOR LAYER 6");
}

verifyTermsModule().catch(err => {
    console.error("Test failed", err);
    process.exit(1);
});
