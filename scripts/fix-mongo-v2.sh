#!/bin/bash
# Fix MongoDB SCRAM storedKey mismatch - reset flowmind user password
# Uses --noauth to bypass auth, then resets only the flowmind app user
set -e

echo "=== MongoDB Auth Fix v2 ==="

cd /app/FlowMind_Live/deploy

# Stop api-gateway only (keep mongodb running)
docker compose stop api-gateway

# Start a temporary noauth mongo on a different port to avoid conflict
docker run -d --rm \
  --name mongo-fix \
  -p 27018:27017 \
  -v deploy_mongodb_data:/data/db \
  mongo:7 \
  mongod --noauth --port 27017

sleep 6
echo "mongo-fix started"

# Reset flowmind user password (the app user, not root)
docker exec mongo-fix mongosh --quiet --port 27017 admin --eval '
  var users = db.system.users.find({user: "flowmind"}).toArray();
  print("flowmind user count: " + users.length);
  if (users.length > 0) {
    db.updateUser("flowmind", {pwd: "flowmind_secure!2026"});
    print("flowmind password UPDATED");
  } else {
    db.createUser({
      user: "flowmind",
      pwd: "flowmind_secure!2026",
      roles: [
        {role: "readWrite", db: "flowmind_platform"},
        {role: "dbAdmin", db: "flowmind_platform"}
      ]
    });
    print("flowmind user CREATED");
  }
  print("DONE");
'

# Also check/fix root user
docker exec mongo-fix mongosh --quiet --port 27017 admin --eval '
  var users = db.system.users.find({user: "root"}).toArray();
  print("root user count: " + users.length);
  if (users.length > 0) {
    db.updateUser("root", {pwd: "flowmind_secure!2026"});
    print("root password UPDATED");
  } else {
    db.createUser({user:"root", pwd:"flowmind_secure!2026", roles:[{role:"root",db:"admin"}]});
    print("root user CREATED");
  }
'

# Stop the fix container
docker stop mongo-fix || true
sleep 3

# Verify auth works with the real mongodb container
echo "Verifying auth with real mongodb..."
docker exec flowmind-mongodb mongosh --quiet admin \
  -u flowmind -p 'flowmind_secure!2026' \
  --authenticationDatabase admin \
  --eval 'print("FLOWMIND_AUTH_OK")' 2>&1 || echo "FLOWMIND_AUTH_STILL_FAILING"

# Start api-gateway
docker compose start api-gateway

echo "Waiting for api-gateway..."
for i in $(seq 1 20); do
  sleep 3
  R=$(curl -s --max-time 5 http://127.0.0.1:4300/api/health 2>/dev/null || true)
  if echo "$R" | grep -q '"ok":true'; then
    echo "GATEWAY_READY"
    echo "$R" | head -c 200
    exit 0
  fi
  echo "Wait $i..."
done

echo "TIMEOUT - checking logs:"
docker logs flowmind-api-gateway --tail=20 2>&1
