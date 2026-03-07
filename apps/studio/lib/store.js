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

  await Promise.all([
    users.createIndex({ id: 1 }, { unique: true }),
    users.createIndex({ email: 1 }, { unique: true, sparse: true }),
    users.createIndex({ phone: 1 }, { unique: true, sparse: true }),
    usageLogs.createIndex({ id: 1 }, { unique: true }),
    usageLogs.createIndex({ userId: 1, createdAt: -1 }),
    usageLogs.createIndex({ createdAt: -1 })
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
      await users.insertOne(user);
      return user;
    },
    async updateUser(id, patch) {
      await users.updateOne({ id }, { $set: patch });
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

module.exports = {
  createStore
};
