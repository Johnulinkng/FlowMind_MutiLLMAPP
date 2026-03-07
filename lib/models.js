const fs = require("node:fs");
const path = require("node:path");

function loadModels(rootDir) {
  const filePath = path.join(rootDir, "config", "models.json");
  const models = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const ids = new Set();

  for (const model of models) {
    if (ids.has(model.id)) {
      throw new Error(`Duplicate model id in config: ${model.id}`);
    }
    ids.add(model.id);
  }

  return models;
}

function findModel(models, id) {
  return models.find((item) => item.id === id) || null;
}

module.exports = {
  findModel,
  loadModels
};
