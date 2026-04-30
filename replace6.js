const fs = require('fs');
let content = fs.readFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', 'utf8');

content = content.replace(
  'const ARTIFACT_VFS_PATHS = new Set(["draft.txt", "opinion_response.txt", "claims_amendment.txt"]);',
  'const ARTIFACT_VFS_PATHS = new Set(["draft.txt", "canvas_artifacts.json"]);'
);

content = content.replace(
  `const CANVAS_PERSISTED_VFS_PATHS = new Set([
    "draft.txt",
    "opinion_response.txt",
    "claims_amendment.txt",
    "source.txt",
    "facts.txt",
    "draft_segments.json"
]);`,
  `const CANVAS_PERSISTED_VFS_PATHS = new Set([
    "draft.txt",
    "canvas_artifacts.json",
    "source.txt",
    "facts.txt",
    "draft_segments.json"
]);`
);

content = content.replace(
  /finalVfsFiles\["opinion_response\.txt"\] \|\|/,
  'finalVfsFiles["canvas_artifacts.json"] ||'
);

content = content.replace(
  /finalVfsFiles\["claims_amendment\.txt"\] \|\|/,
  ''
);

fs.writeFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', content, 'utf8');
console.log("Done");
