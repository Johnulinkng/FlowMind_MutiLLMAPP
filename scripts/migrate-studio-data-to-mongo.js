const fs = require("node:fs");
const path = require("node:path");
const { MongoClient } = require("mongodb");

const projectRoot = path.resolve(__dirname, "..");
const localDataPath = path.join(projectRoot, "runtime", "data", "studio", "storage.json");
const studioEnvPath = path.join(projectRoot, "legacy", "studio-retired", ".env");

loadEnv(studioEnvPath);

function getArgValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) {
    return "";
  }
  return process.argv[index + 1] || "";
}

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    if (!process.env[key]) {
      process.env[key] = stripQuotes(value);
    }
  }
}

function stripQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

async function main() {
  const mongoUri = getArgValue("--uri") || process.env.MONGODB_URI;
  const dbName = getArgValue("--db") || process.env.MONGODB_DB_NAME || "flowmind_studio";

  if (!mongoUri) {
    throw new Error("Missing MongoDB URI. Pass --uri or set MONGODB_URI.");
  }

  if (!fs.existsSync(localDataPath)) {
    throw new Error(`Local storage file not found: ${localDataPath}`);
  }

  const localData = JSON.parse(fs.readFileSync(localDataPath, "utf8"));
  const users = Array.isArray(localData.users) ? localData.users : [];
  const usageLogs = Array.isArray(localData.usageLogs) ? localData.usageLogs : [];

  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 20000 });

  try {
    await client.connect();
    const db = client.db(dbName);
    const usersCollection = db.collection("users");
    const usageCollection = db.collection("usage_logs");

    await Promise.all([
      usersCollection.createIndex({ id: 1 }, { unique: true }),
      usersCollection.createIndex({ email: 1 }, { unique: true, sparse: true }),
      usersCollection.createIndex({ phone: 1 }, { unique: true, sparse: true }),
      usageCollection.createIndex({ id: 1 }, { unique: true }),
      usageCollection.createIndex({ userId: 1, createdAt: -1 })
    ]);

    if (users.length > 0) {
      const userOps = users.map((user) => ({
        updateOne: {
          filter: { id: user.id },
          update: { $set: user },
          upsert: true
        }
      }));
      await usersCollection.bulkWrite(userOps, { ordered: false });
    }

    if (usageLogs.length > 0) {
      const usageOps = usageLogs.map((log) => ({
        updateOne: {
          filter: { id: log.id },
          update: { $set: log },
          upsert: true
        }
      }));
      await usageCollection.bulkWrite(usageOps, { ordered: false });
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          dbName,
          importedUsers: users.length,
          importedUsageLogs: usageLogs.length
        },
        null,
        2
      )
    );
  } finally {
    await client.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        message: error.message
      },
      null,
      2
    )
  );
  process.exit(1);
});
