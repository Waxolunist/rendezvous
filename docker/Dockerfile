FROM node:26.15.0-alpine AS runtime
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
        /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
COPY src/server.js /app/server.js
WORKDIR /app
USER node
EXPOSE 8787
CMD ["node", "server.js"]
