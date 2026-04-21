
const fs = require("fs");
let file = "backend/services/agent-orchestrator/src/legal/tools/epo_client.ts";
let text = fs.readFileSync(file, "utf8");
text = text.replace("`epo:${pubNumber}`", "`flowmind:epo:${pubNumber}`");
fs.writeFileSync(file, text);

