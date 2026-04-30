const { execSync } = require('child_process');

try {
    const out = execSync('ssh aliyun "echo \\"db.getSiblingDB(\'admin\').changeUserPassword(\'flowmind\', \'change-this-mongo-password\')\\" > /tmp/check3.js && docker exec -i temp-mongo mongosh < /tmp/check3.js"', { stdio: 'pipe', encoding: 'utf-8' });
    console.log(out);
} catch(e) {
    console.error(e.stdout || e.message);
}
