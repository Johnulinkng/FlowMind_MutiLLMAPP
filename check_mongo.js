const { execSync } = require('child_process');

try {
    execSync('ssh aliyun "echo \\"db.getSiblingDB(\'admin\').getUsers()\\" > /tmp/check.js && docker exec flowmind-mongodb mongosh < /tmp/check.js"', { stdio: 'inherit' });
} catch(e) {}
