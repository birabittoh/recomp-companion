# SRC lets a deployment repo build this from a submodule (e.g. ext/recomp-companion);
# BRAND_DIR, relative to the context, holds a brand.json for a single-game build;
# EXT_DIR a game's own pages (docs/pwa.md, "Extensions").
ARG SRC=.
ARG BRAND_DIR=${SRC}/pwa/brand.none
ARG EXT_DIR=${SRC}/pwa/ext.none

FROM node:24-alpine AS pwa
ARG SRC
ARG BRAND_DIR
ARG EXT_DIR
WORKDIR /pwa
COPY ${SRC}/pwa/package*.json ./
RUN npm ci
COPY ${SRC}/pwa/ ./
COPY ${BRAND_DIR}/ /brand/
COPY ${EXT_DIR}/ /ext/
RUN if [ -f /ext/package-lock.json ]; then cd /ext && npm ci --omit=dev; fi
RUN if [ -f /brand/brand.json ]; then export RCOMP_BRAND_DIR=/brand; fi; \
    if [ -f /ext/index.ts ] || [ -f /ext/index.tsx ]; then export RCOMP_EXT_DIR=/ext; fi; \
    npm run build

FROM node:24-alpine AS server
ARG SRC
WORKDIR /server
COPY ${SRC}/server/package*.json ./
RUN npm ci
COPY ${SRC}/server/ ./
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ARG SRC
# Commits of the deployment repo and of this module, shown at the bottom of the app's settings.
ARG BUILD_APP=
ARG BUILD_MODULE=
ENV NODE_ENV=production \
    RCOMP_BUILD_APP=${BUILD_APP} \
    RCOMP_BUILD_MODULE=${BUILD_MODULE} \
    RCOMP_PORT=8787 \
    RCOMP_DATA_DIR=/data \
    RCOMP_PACKS_DIR=/app/packs \
    RCOMP_PWA_DIR=/app/pwa
WORKDIR /app
COPY --from=server /server/node_modules ./node_modules
COPY --from=server /server/dist ./dist
COPY --from=server /server/package.json ./
COPY --from=pwa /pwa/dist ./pwa
COPY ${SRC}/packs ./packs
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.RCOMP_PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/src/main.js"]
