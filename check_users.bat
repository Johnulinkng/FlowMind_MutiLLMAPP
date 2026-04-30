ssh aliyun "docker exec -i flowmind-mongodb mongosh << 'EOF'
db.getSiblingDB('admin').getUsers()
EOF
"
