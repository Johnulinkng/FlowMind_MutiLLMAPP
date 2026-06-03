"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetch_prior_art = void 0;
const epo_client_1 = require("./epo_client");
exports.fetch_prior_art = {
    name: "fetch_prior_art",
    description: "Fetches a prior art patent from EPO using its EPODOC publication number (e.g. EP.1000000.A1) and vectorizes it into the system for RAG search.",
    execute: async (args) => {
        const pubNumber = args.pub_number || args.pubNumber || args.query;
        const caseId = args.case_id || "temp_agent";
        const lawyerId = args.lawyer_id || "system";
        if (!pubNumber)
            return { error: "pub_number is required (e.g., EP.1000000.A1 or US.20230000.A1)" };
        try {
            const client = epo_client_1.EpoOAuthClient.getInstance();
            console.log(`[fetch_prior_art] Fetching ${pubNumber} from EPO...`);
            const xml = await client.fetchPatent(pubNumber);
            console.log(`[fetch_prior_art] Sending ${pubNumber} to api-gateway for vectorization...`);
            const API_GATEWAY = process.env.API_GATEWAY_URL || "http://127.0.0.1:4300";
            const base64Content = Buffer.from(xml).toString("base64");
            const req = await fetch(`${API_GATEWAY}/api/v1/cases/${caseId}/documents/base64`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    filename: `${pubNumber}.xml`,
                    base64: base64Content,
                    lawyerId: lawyerId
                })
            });
            if (!req.ok) {
                return { error: `Fetched XML successfully but failed to vectorize: ${await req.text()}` };
            }
            return {
                status: "success",
                message: `Successfully fetched and queued ${pubNumber}.xml for vectorization. You can now use search_patents to query its contents or discuss it.`
            };
        }
        catch (e) {
            return { error: e.message };
        }
    }
};
