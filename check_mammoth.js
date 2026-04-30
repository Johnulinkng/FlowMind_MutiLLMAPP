const { execSync } = require('child_process');
try {
  const result = execSync("ssh aliyun \"docker exec -i flowmind-api-gateway node -e \\\"const { exec } = require('child_process'); const fs = require('fs'); const path = require('path'); const os = require('os'); const temp = path.join(os.tmpdir(), 'test.js'); fs.writeFileSync(temp, 'const mammoth = require(\\\\\\\"mammoth\\\\\\\"); console.log(typeof mammoth);'); exec('node ' + temp, (err, stdout, stderr) => { console.log('stdout:', stdout); console.log('stderr:', stderr); fs.unlinkSync(temp); })\\\"\"", { encoding: 'utf8' });
  console.log(result);
} catch (e) {
  console.error("error:", e.stdout || e.message);
}
