# Cossonay route trainer (Street View) + 3D drive, as a static site (for Gauntlet UX teardowns)
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY index.html streetview.html map.html routes.js advice.js voice-fr.js /usr/share/nginx/html/
COPY data/osm-nodes.json /usr/share/nginx/html/data/osm-nodes.json
COPY 3d/ /usr/share/nginx/html/3d/
COPY voice/ /usr/share/nginx/html/voice/
COPY data/examiner-lines.json /usr/share/nginx/html/data/examiner-lines.json
# telemetry: recorded drives (recordings/index.json + <name>.json + <name>.webm) for the replay viewer /3d/replay.html
COPY recordings/ /usr/share/nginx/html/recordings/
