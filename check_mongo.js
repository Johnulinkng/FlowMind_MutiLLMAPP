db = db.getSiblingDB('flowmind_platform_test');

print("=== TOKEN USAGE REPORT ===");
print("Total records in usage_logs collection: " + db.usage_logs.countDocuments({}));

var oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
var recent = db.usage_logs.find({ createdAt: { $gte: oneDayAgo } }).sort({ createdAt: -1 }).toArray();

print("Usage records in last 24 hours: " + recent.length);

var sumTokens = 0;
var sumCost = 0;
for (var i = 0; i < recent.length; i++) {
  var r = recent[i];
  sumTokens += (r.totalTokens || 0);
  sumCost += (r.responseCost || 0);
}
print("Total tokens used in last 24 hours: " + sumTokens);
print("Total cost in last 24 hours: " + sumCost);

print("\n=== TOP 10 LARGEST USAGE RECORDS IN LAST 24h ===");
var topRecords = db.usage_logs.find({ createdAt: { $gte: oneDayAgo } }).sort({ totalTokens: -1 }).limit(10).toArray();
for (var i = 0; i < topRecords.length; i++) {
  var r = topRecords[i];
  print((i+1) + ". User: " + r.userLabel + " | Model: " + r.modelId + " | Tokens: " + r.totalTokens + " | Cost: " + r.responseCost + " | Date: " + r.createdAt + " | Preview: " + String(r.promptPreview).slice(0, 80));
}

print("\n=== TOKENS BY MODEL (LAST 24h) ===");
var modelGroups = db.usage_logs.aggregate([
  { $match: { createdAt: { $gte: oneDayAgo } } },
  { $group: { _id: "$modelId", count: { $sum: 1 }, totalTokens: { $sum: "$totalTokens" }, totalCost: { $sum: "$responseCost" } } },
  { $sort: { totalTokens: -1 } }
]).toArray();
printjson(modelGroups);

print("\n=== TOKENS BY USER (LAST 24h) ===");
var userGroups = db.usage_logs.aggregate([
  { $match: { createdAt: { $gte: oneDayAgo } } },
  { $group: { _id: "$userLabel", count: { $sum: 1 }, totalTokens: { $sum: "$totalTokens" }, totalCost: { $sum: "$responseCost" } } },
  { $sort: { totalTokens: -1 } }
]).toArray();
printjson(userGroups);

print("\n=== RECENT 10 DOCUMENTS UPLOADED ===");
var recentDocs = db.documents.find({}).sort({ uploadedAt: -1 }).limit(10).toArray();
for (var i = 0; i < recentDocs.length; i++) {
  var d = recentDocs[i];
  print((i+1) + ". Filename: " + d.filename + " | Size: " + d.sizeBytes + " bytes | UploadedAt: " + d.uploadedAt + " | Case ID: " + d.caseId);
}


quit();

