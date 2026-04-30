const { execSync } = require('child_process');
try {
  const result = execSync("ssh aliyun \"docker run --rm --network flowmind_default node:22-alpine sh -c \\\"npm i mongodb && node -e \\\\\\\"const { MongoClient } = require('mongodb'); const client = new MongoClient('mongodb://flowmind:change-this-mongo-password@flowmind-mongodb:27017/flowmind_platform?authSource=admin'); client.connect().then(() => { console.log('success'); process.exit(0); }).catch(e => { console.error('fail:', e.message); process.exit(1); })\\\\\\\"\\\"\"", { encoding: 'utf8' });
  console.log(result);
} catch (e) {
  console.error("error:", e.stdout || e.message);
}
