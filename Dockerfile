FROM nginxinc/nginx-unprivileged:alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf

COPY index.html styles.css app.js exif-util.js gemini-client.js tng-parser.js matcher.js xlsx-patcher.js /usr/share/nginx/html/
COPY vendor/ /usr/share/nginx/html/vendor/
COPY templates/ /usr/share/nginx/html/templates/
COPY LICENSE THIRD_PARTY_NOTICES.md /licenses/

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
