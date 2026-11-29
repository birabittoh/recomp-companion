# syntax=docker/dockerfile:1
FROM node:24-alpine AS pwa
WORKDIR /pwa
COPY pwa/package*.json ./
RUN npm ci
COPY pwa/ ./
RUN npm run build

FROM node:24-alpine AS server
WORKDIR /server
COPY server/package*.json ./
RUN npm ci
COPY server/ ./
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production \
    RCOMP_PORT=8787 \
    RCOMP_DATA_DIR=/data \
    RCOMP_PACKS_DIR=/app/packs \
    RCOMP_PWA_DIR=/app/pwa
WORKDIR /app
COPY --from=server /server/node_modules ./node_modules
COPY --from=server /server/dist ./dist
COPY --from=server /server/package.json ./
COPY --from=pwa /pwa/dist ./pwa
COPY packs ./packs
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.RCOMP_PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/src/main.js"]
