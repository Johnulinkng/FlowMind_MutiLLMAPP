import { Client } from 'ssh2';
import fs from 'fs';
import { execSync } from 'child_process';

const conn = new Client();
const localFile = 'flowmind_hot-reload.tar.gz';
const remoteFile = '/tmp/flowmind_hot-reload.tar.gz';
const serverIP = '47.237.194.136';
const pemKeyPath = 'C:\\Users\\Administrator.SC-202505251914\\Downloads\\flowmind.pem';
const remoteDir = '/app/FlowMind_Live';

console.log('[1/4] Packaging source code from git HEAD...');
try {
  execSync(`git archive --format=tar.gz -o ${localFile} HEAD`);
} catch (err) {
  console.error('Failed to create archive', err);
  process.exit(1);
}

const executeCommands = () => {
    const commands = `
set -e
mkdir -p ${remoteDir}
cd ${remoteDir}
[ -f deploy/.env ] && cp deploy/.env /tmp/_flowmind_env_backup || true
tar -xzf /tmp/flowmind_hot-reload.tar.gz -C ${remoteDir}
rm -f /tmp/flowmind_hot-reload.tar.gz
[ -f /tmp/_flowmind_env_backup ] && mv /tmp/_flowmind_env_backup deploy/.env || true
cd deploy
docker compose build
docker compose stop api-gateway agent-orchestrator web caddy litellm 2>/dev/null || true
docker compose rm -f api-gateway agent-orchestrator web caddy litellm 2>/dev/null || true
docker compose up -d --remove-orphans
docker image prune -f
`;
    console.log('[3/4] Unpacking and rebuilding Docker containers...');
    conn.exec(commands, (err, stream) => {
        if (err) throw err;
        stream.on('close', (code, signal) => {
            console.log(`Command finished. Exit code: ${code}`);
            conn.end();
            process.exit(code);
        }).on('data', (data) => process.stdout.write(data))
          .stderr.on('data', (data) => process.stderr.write(data));
    });
};

console.log(`[2/4] Connecting to Aliyun (${serverIP})...`);
conn.on('ready', () => {
    console.log('Connected. Starting SFTP upload...');
    conn.sftp((err, sftp) => {
        if (err) throw err;
        
        sftp.fastPut(localFile, remoteFile, { step: (total_transferred, chunk, total) => {
            if(total_transferred % (1024*1024*2) === 0) console.log('Transferred ' + Math.round(total_transferred/(1024*1024)) + 'MB');
        }}, (err) => {
            if (err) throw err;
            console.log('Upload complete!');
            executeCommands();
        });
    });
}).on('error', (err) => {
    console.error('Connection error:', err);
}).connect({
    host: serverIP,
    port: 22,
    username: 'root',
    privateKey: fs.readFileSync(pemKeyPath),
    readyTimeout: 30000,
    keepaliveInterval: 10000
});
