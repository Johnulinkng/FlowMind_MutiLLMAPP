
const fs = require("fs");
let file = "backend/services/agent-orchestrator/src/legal/stream/legal-stream.ts";
let text = fs.readFileSync(file, "utf8");

text = text.replace(
    `import { search_laws, search_cases, search_patents, write_file, read_file, write_todos, translate_document } from "../tools";`,
    `import { search_laws, search_cases, search_patents, write_file, read_file, write_todos, translate_document, fetch_prior_art } from "../tools";`
);

text = text.replace(
    `const allTools = [search_laws, search_cases, search_patents, write_file, read_file, write_todos, translate_document];`,
    `const allTools = [search_laws, search_cases, search_patents, write_file, read_file, write_todos, translate_document, fetch_prior_art];`
);

fs.writeFileSync(file, text);

