
const fs = require("fs");
let file = "backend/services/agent-orchestrator/src/legal/tools/fetch_prior_art.ts";
let text = fs.readFileSync(file, "utf8");
text = text.replace("fetchPatentXml", "fetchPatent");
fs.writeFileSync(file, text);

