const { execSync } = require('child_process');

try {
    const out = execSync('ssh aliyun "echo \\"db.messages.find({ role: \'assistant\' }).sort({_id: -1}).limit(1).forEach(m => print(m.content))\\" > /tmp/check_msg2.js && docker exec -i flowmind-mongodb mongosh \'mongodb://flowmind:change-this-mongo-password@localhost:27017/flowmind_platform?authSource=admin\' --quiet < /tmp/check_msg2.js"', { stdio: 'pipe', encoding: 'utf-8' });
    console.log(out);
} catch(e) {
    console.error(e.stdout || e.message);
}
