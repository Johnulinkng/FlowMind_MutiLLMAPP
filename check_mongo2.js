const { execSync } = require('child_process');

try {
    const out = execSync('ssh aliyun "echo \\"printjson(db.getSiblingDB(\'admin\').getUsers())\\" > /tmp/check2.js && docker exec -i temp-mongo mongosh < /tmp/check2.js"', { stdio: 'pipe', encoding: 'utf-8' });
    console.log(out);
} catch(e) {
    console.error(e.stdout || e.message);
}
