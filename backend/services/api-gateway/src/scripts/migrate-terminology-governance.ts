import "dotenv/config";
import * as crypto from "node:crypto";
import { MongoClient } from "mongodb";

const MIGRATION_VERSION = "terminology-governance-v1";
const CONFIRMED_SOURCES = new Set(["manual", "translation", "translation_edit", "source_preflight"]);
const VALID_CONFIRMATIONS = new Set(["unreviewed", "suggested", "confirmed", "rejected"]);

function normalizedTerms(term: any) {
    return Object.fromEntries(["zh", "en", "ja", "ko"]
        .map(language => [language, String(term?.terms?.[language] ?? term?.[language] ?? "").trim()])
        .filter(([, value]) => value));
}

function migrationDecision(term: any) {
    const explicit = String(term?.confirmationLevel || "").trim().toLowerCase();
    const source = String(term?.source || "system").trim().toLowerCase();
    if (VALID_CONFIRMATIONS.has(explicit)) {
        return { confirmationLevel: explicit, decision: "preserved", reason: "Existing confirmation level preserved." };
    }
    if (CONFIRMED_SOURCES.has(source)) {
        return {
            confirmationLevel: "confirmed",
            decision: "confirmed_by_user_action",
            reason: `Legacy source '${source}' is produced only by an explicit user confirmation action.`,
        };
    }
    return {
        confirmationLevel: "suggested",
        decision: "suggested_unverified",
        reason: `Legacy source '${source}' does not prove user confirmation.`,
    };
}

async function main() {
    const uri = process.env.MONGODB_URI;
    const dbName = process.env.MONGODB_DB_NAME;
    if (!uri || !dbName) throw new Error("MONGODB_URI and MONGODB_DB_NAME are required");
    const args = process.argv.slice(2);
    const apply = args.includes("--apply");
    const rollbackIndex = args.indexOf("--rollback");
    const client = new MongoClient(uri);
    await client.connect();
    try {
        const db = client.db(dbName);
        const terms = db.collection("terms");
        if (rollbackIndex >= 0) {
            const backupName = args[rollbackIndex + 1];
            if (!backupName) throw new Error("--rollback requires a backup collection name");
            const backup = db.collection(backupName);
            const backupCount = await backup.countDocuments();
            if (backupCount === 0) throw new Error(`Backup collection ${backupName} is empty or missing`);
            await terms.deleteMany({});
            const rows = await backup.find({}).toArray();
            if (rows.length > 0) await terms.insertMany(rows);
            console.log(JSON.stringify({ mode: "rollback", backupName, restored: rows.length }, null, 2));
            return;
        }

        const rows = await terms.find({}).toArray();
        const changes = rows.map(term => {
            const termMap = normalizedTerms(term);
            const languages = Object.keys(termMap);
            const decision = migrationDecision(term);
            const now = new Date().toISOString();
            return {
                id: term.id,
                update: {
                    terms: termMap,
                    zh: termMap.zh || "",
                    en: termMap.en || "",
                    sourceLanguage: term.sourceLanguage && termMap[term.sourceLanguage]
                        ? term.sourceLanguage
                        : languages[0],
                    targetLanguage: term.targetLanguage && termMap[term.targetLanguage] && term.targetLanguage !== term.sourceLanguage
                        ? term.targetLanguage
                        : languages.find(language => language !== (term.sourceLanguage || languages[0])),
                    confirmationLevel: decision.confirmationLevel,
                    confidence: Number.isFinite(term.confidence) ? Math.max(0, Math.min(1, Number(term.confidence))) : decision.confirmationLevel === "confirmed" ? 1 : 0.6,
                    status: decision.confirmationLevel === "rejected" ? "quarantined" : "active",
                    isPreferred: typeof term.isPreferred === "boolean" ? term.isPreferred : decision.confirmationLevel === "confirmed",
                    version: Math.max(1, Number(term.version) || 1),
                    governanceMigration: {
                        version: MIGRATION_VERSION,
                        decision: decision.decision,
                        reason: decision.reason,
                        migratedAt: now,
                    },
                    updatedAt: term.updatedAt || now,
                },
            };
        });

        const summary = changes.reduce((acc: Record<string, number>, change: any) => {
            const decision = change.update.governanceMigration.decision;
            acc[decision] = (acc[decision] || 0) + 1;
            return acc;
        }, {});
        if (!apply) {
            console.log(JSON.stringify({ mode: "dry-run", total: changes.length, summary }, null, 2));
            return;
        }

        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const backupName = `terms_backup_${MIGRATION_VERSION.replace(/-/g, "_")}_${stamp}`;
        if (rows.length > 0) await db.collection(backupName).insertMany(rows);
        if (changes.length > 0) {
            await terms.bulkWrite(changes.map(change => ({
                updateOne: { filter: { id: change.id }, update: { $set: change.update } },
            })));
        }

        const migrated = await terms.find({ "governanceMigration.version": MIGRATION_VERSION }).toArray();
        const groups = new Map<string, any[]>();
        for (const term of migrated) {
            if (term.status === "quarantined") continue;
            const map = normalizedTerms(term);
            const sourceLanguage = term.sourceLanguage;
            const targetLanguage = term.targetLanguage;
            if (!sourceLanguage || !targetLanguage || !map[sourceLanguage] || !map[targetLanguage]) continue;
            const key = `${term.orgId}\n${term.userId}\n${sourceLanguage}\n${map[sourceLanguage].toLocaleLowerCase()}\n${targetLanguage}`;
            const group = groups.get(key) || [];
            group.push(term);
            groups.set(key, group);
        }
        let conflictGroups = 0;
        for (const [key, group] of groups) {
            const targets = new Set(group.map(term => normalizedTerms(term)[term.targetLanguage]?.toLocaleLowerCase()));
            if (targets.size < 2) continue;
            conflictGroups += 1;
            const conflictGroupId = `term_conflict_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
            const preferred = group.slice().sort((left, right) => {
                const confirmed = Number(right.confirmationLevel === "confirmed") - Number(left.confirmationLevel === "confirmed");
                if (confirmed !== 0) return confirmed;
                return String(right.updatedAt || "").localeCompare(String(left.updatedAt || ""));
            })[0];
            await terms.updateMany(
                { id: { $in: group.map(term => term.id) } },
                { $set: { conflictGroupId, isPreferred: false } },
            );
            if (preferred) await terms.updateOne({ id: preferred.id }, { $set: { isPreferred: true } });
        }
        console.log(JSON.stringify({ mode: "apply", total: changes.length, summary, conflictGroups, backupName }, null, 2));
    } finally {
        await client.close();
    }
}

void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
