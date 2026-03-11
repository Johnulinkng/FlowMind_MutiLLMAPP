const http = require("node:http");

const { loadEnvFiles, readConfig } = require("./lib/env");
const { createNodeHandler } = require("./lib/app");

loadEnvFiles();

const config = readConfig();
const server = http.createServer(createNodeHandler());

server.listen(config.port, () => {
  console.log(`FlowMind Multi-LLM Console listening on http://127.0.0.1:${config.port}`);
});
