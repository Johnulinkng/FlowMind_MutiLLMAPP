import * as crypto from "node:crypto";
import { MongoClient } from "mongodb";
import { env } from "../common/env";
import {
  CASE_ARTIFACT_INDEX_VERSION,
  extractCaseArtifactDescriptors,
} from "../modules/cases/cases.service";
import type {
  StoredCaseArtifact,
  StoredMessage,
  StoredSession,
} from "../modules/storage/store.service";

async function migrateCaseArtifactIndex(): Promise<void> {
  const client = new MongoClient(env.MONGODB_URI);
  await client.connect();
  try {
    const db = client.db(env.MONGODB_DB_NAME);
    const artifacts = db.collection<StoredCaseArtifact>("case_artifacts");
    const messages = db.collection<StoredMessage>("messages");
    const sessions = db.collection<StoredSession>("sessions");
    const legacyMessageIds = await artifacts.distinct("messageId", {
      indexVersion: { $ne: CASE_ARTIFACT_INDEX_VERSION },
    });

    let migrated = 0;
    let removed = 0;
    for (const messageId of legacyMessageIds) {
      const message = await messages.findOne({ id: messageId });
      if (!message) {
        const result = await artifacts.deleteMany({ messageId });
        removed += result.deletedCount;
        continue;
      }
      const session = await sessions.findOne({ id: message.sessionId });
      const descriptors = extractCaseArtifactDescriptors(message.content);
      if (!session?.caseId || descriptors.length === 0) {
        const result = await artifacts.deleteMany({ messageId });
        removed += result.deletedCount;
        continue;
      }

      const indexedAt = new Date().toISOString();
      const artifactIds = descriptors.map((descriptor) => descriptor.artifactId);
      for (const descriptor of descriptors) {
        const id = `artifact_${crypto.createHash("sha256").update(`${message.id}:${descriptor.artifactId}`).digest("hex").slice(0, 32)}`;
        await artifacts.updateOne(
          { messageId: message.id, artifactId: descriptor.artifactId },
          {
            $set: {
              id,
              caseId: session.caseId,
              sessionId: session.id,
              messageId: message.id,
              artifactId: descriptor.artifactId,
              title: descriptor.title,
              kind: descriptor.kind,
              canvasIntent: descriptor.canvasIntent,
              indexVersion: CASE_ARTIFACT_INDEX_VERSION,
              createdAt: message.createdAt,
              updatedAt: indexedAt,
            },
          },
          { upsert: true }
        );
        migrated += 1;
      }
      const result = await artifacts.deleteMany({
        messageId: message.id,
        artifactId: { $nin: artifactIds },
      });
      removed += result.deletedCount;
    }
    process.stdout.write(JSON.stringify({ legacyMessages: legacyMessageIds.length, migrated, removed }) + "\n");
  } finally {
    await client.close();
  }
}

void migrateCaseArtifactIndex().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exitCode = 1;
});
