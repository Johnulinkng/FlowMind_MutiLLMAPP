const { Client } = require('ssh2');

const conn = new Client();
const localFile = 'd:\\\\FLOWMIND\\\\flowmind.tar.gz';
const remoteFile = '/app/flowmind.tar.gz';

const executeCommands = () => {
    const commands = [
        'set -e',
        'cd /app',
        'rm -rf FlowMind',
        'mkdir FlowMind',
        'tar -xzf flowmind.tar.gz -C FlowMind',
        'cd FlowMind/deploy',
        'echo "Rebuilding web container..."',
        'docker compose build web',
        'echo "Restarting containers..."',
        'docker compose up -d',
        'echo "--- DONE ---"'
    ].join(' && ');

    console.log('Executing deployment commands...');
    conn.exec(commands, (err, stream) => {
        if (err) {
            console.error(err);
            conn.end();
            return;
        }
        stream.on('close', (code, signal) => {
            console.log(`\\nDeployment finished with exit code ${code}`);
            conn.end();
        }).on('data', (data) => {
            process.stdout.write(data.toString());
        }).stderr.on('data', (data) => {
            process.stderr.write(data.toString());
        });
    });
};

console.log('Connecting to Aliyun...', '8.219.112.31');

conn.on('ready', () => {
    console.log('Connected. Starting sequential SFTP upload...');
    conn.sftp((err, sftp) => {
        if (err) throw err;

        console.log(`Uploading ${localFile} to ${remoteFile} (single stream)...`);
        // Use put instead of fastPut to avoid concurrent connection drops
        sftp.put(localFile, remoteFile, { readStreamOptions: { highWaterMark: 65536 } }, (err) => {
            if (err) {
                console.error('SFTP Error:', err);
                conn.end();
                return;
            }
            console.log('Upload complete!');
            executeCommands();
        });
    });
}).on('error', (err) => {
    console.error('Connection error:', err);
}).connect({
    host: '8.219.112.31',
    port: 22,
    username: 'root',
    password: 'Aa27666839',
    readyTimeout: 30000,
    keepaliveInterval: 10000
});
