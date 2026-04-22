sed -i 's/^ALIYUN_ACCESS_KEY_ID=.*$/ALIYUN_ACCESS_KEY_ID=LTAI5t8xgmTmaoF5W7CrpV11/' /root/FlowMind/deploy/.env
sed -i 's/^ALIYUN_ACCESS_KEY_SECRET=.*$/ALIYUN_ACCESS_KEY_SECRET=wazx0vAvmvEFvnMQfX2Uii0TrCbU0S/' /root/FlowMind/deploy/.env
cd /root/FlowMind/deploy && docker compose restart api-gateway
