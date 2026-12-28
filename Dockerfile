FROM node:24-alpine

RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
  && addgroup -g 568 -S apps \
  && adduser -u 568 -S apps -G apps \
  && mkdir -p /app/public /data /licenses \
  && chown -R 568:568 /data \
  && chmod 750 /data

WORKDIR /app

COPY server.mjs /app/server.mjs
COPY index.html styles.css app.js exif-util.js gemini-client.js tng-parser.js matcher.js xlsx-patcher.js /app/public/
COPY vendor/ /app/public/vendor/
COPY templates/ /app/public/templates/
COPY LICENSE THIRD_PARTY_NOTICES.md /licenses/

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data

VOLUME ["/data"]

USER 568:568

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

CMD ["node", "/app/server.mjs"]
