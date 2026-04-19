
const fs = require("fs");
let comp = fs.readFileSync("deploy/docker-compose.yml", "utf8").replace(/\r\n/g, "\n");
comp = comp.replace(
    /      LITELLM_MASTER_KEY: \${LITELLM_MASTER_KEY}\n      API_GATEWAY_URL: http:\/\/api-gateway:4300/,
    `      LITELLM_MASTER_KEY: \${LITELLM_MASTER_KEY}\n      API_GATEWAY_URL: http://api-gateway:4300\n      REDIS_URL: \${REDIS_URL}`
);
comp = comp.replace(
    /      LITELLM_MASTER_KEY: \${LITELLM_MASTER_KEY}\n      GEMINI_API_KEY: \${GEMINI_API_KEY}/,
    `      LITELLM_MASTER_KEY: \${LITELLM_MASTER_KEY}\n      GEMINI_API_KEY: \${GEMINI_API_KEY}\n      REDIS_URL: \${REDIS_URL}`
);
fs.writeFileSync("deploy/docker-compose.yml", comp);

