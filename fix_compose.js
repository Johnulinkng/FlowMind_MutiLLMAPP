
const fs = require("fs");
let comp = fs.readFileSync("deploy/docker-compose.yml", "utf8");
if (!comp.includes("flowmind-redis")) {
    comp = comp.replace("services:\n", "services:\n  redis:\n    image: redis:alpine\n    container_name: flowmind-redis\n    restart: unless-stopped\n    ports:\n      - \"6379:6379\"\n    volumes:\n      - redis_data:/data\n\n");
    comp = comp.replace(/REDIS_URL: [^\n]+/g, "REDIS_URL: redis://redis:6379");
    comp += "  redis_data:\n";
    fs.writeFileSync("deploy/docker-compose.yml", comp);
    console.log("Redis added successfully");
}

