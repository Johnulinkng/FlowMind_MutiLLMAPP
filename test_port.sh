#!/bin/bash
docker exec flowmind-agent-orchestrator node -e "
var n = require('net');
var s = n.createConnection(4501, '127.0.0.1', function() {
  console.log('PORT 4501 CONNECTED');
  s.end();
});
s.on('error', function(e) {
  console.log('PORT 4501 ERROR: ' + e.message);
});
"
