import assert from "node:assert/strict";
import xlsx from "xlsx";

import { TermsService } from "../backend/services/api-gateway/dist/modules/terminology/terms.service.js";
import { fallbackTermsFromDiff } from "../backend/services/agent-orchestrator/dist/legal/tasks/terminology-extraction.js";

function getByPath(value, path) {
  return path.split(".").reduce((current, part) => current?.[part], value);
}

function matches(record, query) {
  if (query?.$or) return query.$or.some((item) => matches(record, item));
  return Object.entries(query || {}).every(([key, expected]) => getByPath(record, key) === expected);
}

class FakeTermsCollection {
  constructor() {
    this.rows = [];
  }

  find(query = {}) {
    const rows = this.rows.filter((row) => matches(row, query));
    return {
      limit: (limit) => ({
        toArray: async () => rows.slice(0, limit),
      }),
      toArray: async () => rows,
    };
  }

  async insertOne(record) {
    this.rows.push({ ...record });
    return { acknowledged: true, insertedId: record.id };
  }

  async deleteOne(query) {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !matches(row, query));
    return { deletedCount: before - this.rows.length };
  }
}

async function main() {
  const fakeStore = { terms: new FakeTermsCollection() };
  const service = new TermsService(fakeStore);
  const orgId = "org_smoke";
  const userId = "user_smoke";

  const saved = await service.addTerm(orgId, userId, {
    terms: {
      zh: "权利要求",
      en: "claim",
      ja: "請求項",
      ko: "청구항",
    },
    domain: "patent",
    source: "manual",
  });

  assert.equal(saved.terms.zh, "权利要求");
  assert.equal(saved.terms.ja, "請求項");
  assert.equal(saved.terms.ko, "청구항");

  const duplicate = await service.addTerm(orgId, userId, {
    ja: "請求項",
    ko: "청구항",
    domain: "patent",
    source: "manual",
  });
  assert.equal(duplicate.id, saved.id, "ja/ko duplicate should resolve to the existing term");

  const legacy = await service.addTerm(orgId, userId, {
    zh: "说明书",
    en: "specification",
    domain: "patent",
    source: "manual",
  });
  assert.equal(legacy.terms.zh, "说明书");
  assert.equal(legacy.terms.en, "specification");

  const workbook = xlsx.utils.book_new();
  const worksheet = xlsx.utils.aoa_to_sheet([
    ["zh", "en", "ja", "ko", "domain"],
    ["实施例", "embodiment", "実施例", "실시예", "patent"],
  ]);
  xlsx.utils.book_append_sheet(workbook, worksheet, "terms");
  const base64Content = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" }).toString("base64");
  const imported = await service.importDictionary(orgId, userId, base64Content);
  assert.equal(imported.imported, 1);

  const csvContent = [
    "zh,en,ja,ko,domain",
    "技术领域,technical field,技術分野,기술분야,patent",
  ].join("\n");
  const csvImported = await service.importDictionary(orgId, userId, Buffer.from(csvContent, "utf8").toString("base64"));
  assert.equal(csvImported.imported, 1);

  const listed = await service.listTerms(orgId, userId);
  assert.equal(listed.length, 4);
  assert.ok(listed.some((term) => term.terms.ja === "実施例" && term.terms.ko === "실시예"));
  assert.ok(listed.some((term) => term.terms.zh === "技术领域" && term.terms.ja === "技術分野" && term.terms.ko === "기술분야"));

  const jaToKoFallback = fallbackTermsFromDiff(
    "請求項",
    [{ before: "청구 범위", after: "청구항" }],
    "ja",
    "ko",
  );
  assert.equal(jaToKoFallback.length, 1);
  assert.equal(jaToKoFallback[0].sourceLanguage, "ja");
  assert.equal(jaToKoFallback[0].targetLanguage, "ko");
  assert.equal(jaToKoFallback[0].terms.ja, "請求項");
  assert.equal(jaToKoFallback[0].terms.ko, "청구항");

  console.log("Multilingual terminology smoke passed.");
  console.log(JSON.stringify({
    savedTerms: listed.map((term) => term.terms),
    fallbackCandidate: jaToKoFallback[0],
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
