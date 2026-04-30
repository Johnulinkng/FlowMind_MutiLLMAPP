const { execSync } = require('child_process');

try {
    const out = execSync('ssh aliyun "echo \\"printjson(db.messages.find({ role: \'assistant\' }).sort({_id: -1}).limit(1).toArray())\\" > /tmp/check_msg.js && docker exec -i flowmind-mongodb mongosh \'mongodb://flowmind:change-this-mongo-password@localhost:27017/flowmind_platform?authSource=admin\' --quiet < /tmp/check_msg.js"', { stdio: 'pipe', encoding: 'utf-8' });
    console.log(out);
} catch(e) {
    console.error(e.stdout || e.message);
}
