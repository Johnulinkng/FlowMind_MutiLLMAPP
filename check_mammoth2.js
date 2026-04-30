const { execSync } = require('child_process');
try {
  const result = execSync("ssh aliyun \"docker exec -i flowmind-api-gateway node -e \\\"const fs = require('fs'); const cp = require('child_process'); fs.writeFileSync('/tmp/test-worker.js', 'const mammoth = require(\\\\\\\"mammoth\\\\\\\"); mammoth.extractRawText({path: \\\\\\\"uploads/cases/temp_1777547131977/1612147  OA4答复意见归纳.docx\\\\\\\"}).then(r => { console.log(r.value.substring(0, 100)); process.exit(0); }).catch(e => { console.error(e.message); process.exit(1); })'); cp.exec('node /tmp/test-worker.js', (err, stdout, stderr) => { console.log('STDOUT:', stdout); console.log('STDERR:', stderr); console.log('ERR:', err); });\\\"\"", { encoding: 'utf8' });
  console.log(result);
} catch (e) {
  console.error("error:", e.stdout || e.message);
}
