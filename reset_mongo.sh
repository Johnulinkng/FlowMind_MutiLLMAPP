#!/bin/bash
docker stop flowmind-mongodb
VOLUME_NAME=$(docker inspect flowmind-mongodb --format '{{ range .Mounts }}{{ if eq .Destination "/data/db" }}{{ .Name }}{{ end }}{{ end }}')
echo "Using volume: $VOLUME_NAME"
docker run -d --name temp-mongo -v $VOLUME_NAME:/data/db mongo:7
sleep 5
docker exec temp-mongo mongosh admin --eval 'db.changeUserPassword("flowmind", "flowmind_secure!2026")'
docker stop temp-mongo
docker rm -v temp-mongo
docker start flowmind-mongodb
sleep 3
docker restart flowmind-api-gateway
