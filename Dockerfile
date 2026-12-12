# Cossonay route trainer as a static site (for Gauntlet UX teardowns)
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY index.html map.html routes.js advice.js /usr/share/nginx/html/
