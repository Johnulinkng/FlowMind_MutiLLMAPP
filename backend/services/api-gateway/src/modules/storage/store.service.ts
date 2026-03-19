import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { MongoClient, type Collection } from "mongodb";

import { env } from "../../common/env";

export interface StoredUser {
  id: string;
  email?: string;
  phone?: string;
  displayName: string;
  role: "admin" | "lawyer" | "user" | "viewer";
  orgId: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface UsageLogRecord {
  id: string;
  userId: string;
  userLabel: string;
  modelId: string;
  provider: string;
  createdAt: string;
  success: boolean;
  durationMs: number;
  useWebSearch: boolean;
  hasImage: boolean;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  responseCost: number;
  promptPreview: string;
  error: string;
}

@Injectable()
export class StoreService implements OnModuleInit, OnModuleDestroy {
  readonly mode = "mongodb" as const;

  private client!: MongoClient;
  private users!: Collection<StoredUser>;
  private usageLogs!: Collection<UsageLogRecord>;

  async onModuleInit() {
    this.client = new MongoClient(env.MONGODB_URI, {
      connectTimeoutMS: 15000,
      serverSelectionTimeoutMS: 15000,
      socketTimeoutMS: 15000
    });

    await this.client.connect();

    const db = this.client.db(env.MONGODB_DB_NAME);
    this.users = db.collection<StoredUser>("users");
    this.usageLogs = db.collection<UsageLogRecord>("usage_logs");

    await this.normalizeLegacyUserIdentifiers();
    await Promise.all([
      this.users.createIndex({ id: 1 }, { unique: true }),
      this.usageLogs.createIndex({ id: 1 }, { unique: true }),
      this.usageLogs.createIndex({ userId: 1, createdAt: -1 }),
      this.usageLogs.createIndex({ createdAt: -1 })
    ]);

    await Promise.all([
      this.ensureOptionalUniqueIndex({
        name: "email_1",
        key: { email: 1 },
        partialFilterExpression: { email: { $type: "string" } }
      }),
      this.ensureOptionalUniqueIndex({
        name: "phone_1",
        key: { phone: 1 },
        partialFilterExpression: { phone: { $type: "string" } }
      })
    ]);
  }

  async onModuleDestroy() {
    await this.client?.close();
  }

  async listUsers() {
    return this.users.find({}).sort({ createdAt: 1 }).toArray();
  }

  async findUserById(id: string) {
    return this.users.findOne({ id });
  }

  async findUserByIdentifier(identifier: { email: string | null; phone: string | null }) {
    if (identifier.email) {
      return this.users.findOne({ email: identifier.email });
    }

    if (identifier.phone) {
      return this.users.findOne({ phone: identifier.phone });
    }

    return null;
  }

  async createUser(user: StoredUser) {
    const document = this.normalizeUserDocument(user);
    await this.users.insertOne(document);
    return document;
  }

  async updateUser(id: string, patch: Partial<StoredUser>) {
    const update = this.buildUserPatch(patch);
    if (Object.keys(update).length > 0) {
      await this.users.updateOne({ id }, update as any);
    }

    return this.users.findOne({ id });
  }

  async appendUsage(log: UsageLogRecord) {
    await this.usageLogs.insertOne(log);
    return log;
  }

  async listUsageLogs({
    userId = null,
    from = null,
    limit = 0
  }: {
    userId?: string | null;
    from?: string | null;
    limit?: number;
  } = {}) {
    const query: Record<string, unknown> = {};

    if (userId) {
      query.userId = userId;
    }

    if (from) {
      query.createdAt = { $gte: from };
    }

    let cursor = this.usageLogs.find(query).sort({ createdAt: -1 });
    if (limit > 0) {
      cursor = cursor.limit(limit);
    }

    return cursor.toArray();
  }

  private async normalizeLegacyUserIdentifiers() {
    await Promise.all([
      this.users.updateMany(
        { $or: [{ email: null }, { email: "" }, { email: { $exists: false } }] } as any,
        {
          $unset: { email: "" }
        }
      ),
      this.users.updateMany(
        { $or: [{ phone: null }, { phone: "" }, { phone: { $exists: false } }] } as any,
        {
          $unset: { phone: "" }
        }
      )
    ]);
  }

  private async ensureOptionalUniqueIndex(input: {
    name: string;
    key: Record<string, 1>;
    partialFilterExpression: Record<string, unknown>;
  }) {
    const existingIndexes = await this.users.indexes();
    const existing = existingIndexes.find((index) => index.name === input.name);
    const shouldRebuild =
      !existing ||
      existing.unique !== true ||
      existing.sparse === true ||
      JSON.stringify(existing.key ?? {}) !== JSON.stringify(input.key) ||
      JSON.stringify(existing.partialFilterExpression ?? null) !==
      JSON.stringify(input.partialFilterExpression);

    if (!shouldRebuild) {
      return;
    }

    if (existing) {
      await this.users.dropIndex(input.name);
    }

    await this.users.createIndex(input.key, {
      name: input.name,
      unique: true,
      partialFilterExpression: input.partialFilterExpression
    });
  }

  private normalizeUserDocument(user: StoredUser) {
    const document = { ...user };

    if (!document.email) {
      delete document.email;
    }

    if (!document.phone) {
      delete document.phone;
    }

    return document;
  }

  private buildUserPatch(patch: Partial<StoredUser>) {
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, "" | 1 | true> = {};

    for (const [key, value] of Object.entries(patch)) {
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
}
