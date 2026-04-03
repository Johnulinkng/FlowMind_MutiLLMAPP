#!/bin/bash
# Fix MongoDB SCRAM storedKey mismatch
# Correct approach: stop real mongodb FIRST, then start noauth on same volume
# Password comes from .env file to avoid hardcoding wrong value
set -e

echo "=== MongoDB Auth Fix v3 ==="
cd /app/FlowMind_Live/deploy

# Read actual password from .env
MONGO_PWD=$(grep MONGODB_ROOT_PASSWORD .env | cut -d= -f2 | tr -d '\r\n')
echo "Using password from .env (length: ${#MONGO_PWD})"

# Step 1: Stop both api-gateway and mongodb
echo "Stopping api-gateway and mongodb..."
docker compose stop api-gateway mongodb
sleep 3

# Step 2: Start noauth mongo on same volume (no conflict now)
echo "Starting noauth mongo..."
docker run -d --rm \
  --name mongo-fix \
  -v deploy_mongodb_data:/data/db \
  mongo:7 \
  mongod --noauth

sleep 8
echo "mongo-fix container status:"
docker ps | grep mongo-fix || echo "WARNING: mongo-fix not running"

# Step 3: Reset passwords using a JS file to avoid quoting issues
cat > /tmp/mongo-reset.js << JSEOF
var pw = process.env.MONGO_PWD;
var users = db.system.users.find({user: "flowmind"}).toArray();
print("flowmind user count: " + users.length);
if (users.length > 0) {
  db.updateUser("flowmind", {pwd: pw});
  print("flowmind password UPDATED");
} else {
  db.createUser({user:"flowmind", pwd:pw, roles:[{role:"readWrite",db:"flowmind_platform"},{role:"dbAdmin",db:"flowmind_platform"}]});
  print("flowmind user CREATED");
}
var roots = db.system.users.find({user: "root"}).toArray();
print("root user count: " + roots.length);
if (roots.length > 0) {
  db.updateUser("root", {pwd: pw});
  print("root password UPDATED");
} else {
  db.createUser({user:"root", pwd:pw, roles:[{role:"root",db:"admin"}]});
  print("root user CREATED");
}
print("ALL_DONE");
JSEOF

docker cp /tmp/mongo-reset.js mongo-fix:/tmp/mongo-reset.js
docker exec -e MONGO_PWD="$MONGO_PWD" mongo-fix mongosh --quiet admin /tmp/mongo-reset.js

# Step 4: Stop noauth container
echo "Stopping mongo-fix..."
docker stop mongo-fix || true
sleep 4

# Step 5: Start real mongodb
echo "Starting mongodb..."
docker compose start mongodb
sleep 10

echo "Verifying auth with real mongodb..."
docker exec -e MONGO_PWD="$MONGO_PWD" flowmind-mongodb \
  mongosh --quiet admin \
  -u flowmind -p "$MONGO_PWD" \
  --authenticationDatabase admin \
  --eval 'print("FLOWMIND_AUTH_OK")' 2>&1 || echo "FLOWMIND_AUTH_STILL_FAILING"

# Step 6: Start api-gateway
docker compose start api-gateway

echo "Waiting for api-gateway to be healthy..."
for i in $(seq 1 20); do
  sleep 3
  R=$(curl -s --max-time 5 http://127.0.0.1:4300/api/health 2>/dev/null || true)
  if echo "$R" | grep -q '"ok":true'; then
    echo "GATEWAY_READY"
    echo "$R"
    exit 0
  fi
  echo "Wait $i/20..."
done

echo "TIMEOUT - gateway logs:"
docker logs flowmind-api-gateway --tail=20 2>&1
exit 1
