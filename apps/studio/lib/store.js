const { MongoClient } = require("mongodb");

let clientPromise;

async function createStore({ uri, dbName }) {
  if (!clientPromise) {
    const client = new MongoClient(uri, {
      connectTimeoutMS: 15000,
      serverSelectionTimeoutMS: 15000,
      socketTimeoutMS: 15000
    });
    clientPromise = client.connect();
  }

  const client = await clientPromise;
  const db = client.db(dbName);
  const users = db.collection("users");
  const usageLogs = db.collection("usage_logs");

  await normalizeLegacyUserIdentifiers(users);
  await Promise.all([
    users.createIndex({ id: 1 }, { unique: true }),
    usageLogs.createIndex({ id: 1 }, { unique: true }),
    usageLogs.createIndex({ userId: 1, createdAt: -1 }),
    usageLogs.createIndex({ createdAt: -1 })
  ]);
  await Promise.all([
    ensureOptionalUniqueIndex(users, {
      name: "email_1",
      key: { email: 1 },
      partialFilterExpression: { email: { $type: "string" } }
    }),
    ensureOptionalUniqueIndex(users, {
      name: "phone_1",
      key: { phone: 1 },
      partialFilterExpression: { phone: { $type: "string" } }
    })
  ]);

  return {
    mode: "mongodb",
    async listUsers() {
      return users.find({}).sort({ createdAt: 1 }).toArray();
    },
    async findUserById(id) {
      return users.findOne({ id });
    },
    async findUserByIdentifier({ email, phone }) {
      if (email) {
        return users.findOne({ email });
      }
      if (phone) {
        return users.findOne({ phone });
      }
      return null;
    },
    async createUser(user) {
      const document = normalizeUserDocument(user);
      await users.insertOne(document);
      return document;
    },
    async updateUser(id, patch) {
      const update = buildUserPatch(patch);
      if (Object.keys(update).length > 0) {
        await users.updateOne({ id }, update);
      }
      return users.findOne({ id });
    },
    async appendUsage(log) {
      await usageLogs.insertOne(log);
      return log;
    },
    async listUsageLogs({ userId = null, from = null, limit = 0 } = {}) {
      const query = {};
      if (userId) {
        query.userId = userId;
      }
      if (from) {
        query.createdAt = { $gte: from };
      }

      let cursor = usageLogs.find(query).sort({ createdAt: -1 });
      if (limit > 0) {
        cursor = cursor.limit(limit);
      }
      return cursor.toArray();
    }
  };
}

async function normalizeLegacyUserIdentifiers(users) {
  await Promise.all([
    users.updateMany(
      { $or: [{ email: null }, { email: "" }] },
      { $unset: { email: "" } }
    ),
    users.updateMany(
      { $or: [{ phone: null }, { phone: "" }] },
      { $unset: { phone: "" } }
    )
  ]);
}

async function ensureOptionalUniqueIndex(collection, { name, key, partialFilterExpression }) {
  const existingIndexes = await collection.indexes();
  const existing = existingIndexes.find((index) => index.name === name);
  const shouldRebuild =
    !existing ||
    existing.unique !== true ||
    existing.sparse === true ||
    JSON.stringify(existing.key || {}) !== JSON.stringify(key) ||
    JSON.stringify(existing.partialFilterExpression || null) !== JSON.stringify(partialFilterExpression);

  if (!shouldRebuild) {
    return;
  }

  if (existing) {
    await collection.dropIndex(name);
  }

  await collection.createIndex(key, {
    name,
    unique: true,
    partialFilterExpression
  });
}

function normalizeUserDocument(user) {
  const document = { ...user };
  if (!document.email) {
    delete document.email;
  }
  if (!document.phone) {
    delete document.phone;
  }
  return document;
}

function buildUserPatch(patch) {
  const $set = {};
  const $unset = {};

  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined) {
      continue;
    }

    if ((key === "email" || key === "phone") && !value) {
      $unset[key] = "";
      continue;
    }

    $set[key] = value;
  }

  return {
    ...(Object.keys($set).length > 0 ? { $set } : {}),
    ...(Object.keys($unset).length > 0 ? { $unset } : {})
  };
}

module.exports = {
  createStore
};
