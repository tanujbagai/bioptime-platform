# The Bioptime demo server as one container image, for a host that builds from this repository (render.yaml) or for
# `docker build` and `docker run` on any computer. See docs/HOSTING.md.
#
# Three stages. The first builds the portal (apps/dashboard) and the server, which esbuild makes into one file with
# every package inside it (apps/api/dist/server.mjs). The second is the same Node without npm, yarn and corepack,
# which nothing here runs, and without the programs that would let a process become root. The image itself holds only
# that Node, the server file with its migrations, the portal, the built-in site (apps/home) and the exercise media:
# no node_modules, no sources, no tests, no environment file, no data.
#
# The server runs as the unprivileged user `node`, starts with the hosted profile (api/hosted.ts) and keeps its data
# in /data, a folder only it may write to. Mount a disk there to keep the data; without one the data lasts as long
# as the container. Give the server the port in PORT (a host does that by itself).

FROM node:24-bookworm-slim AS build
WORKDIR /src
# the package lists first: the installed packages are reused while they do not change
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/design-system/package.json packages/design-system/
COPY packages/domain/package.json packages/domain/
RUN npm ci --no-audit --no-fund
COPY packages packages
COPY apps/api apps/api
COPY apps/dashboard apps/dashboard
RUN npm run dashboard:build && npm run api:bundle

FROM node:24-bookworm-slim AS node-only
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/docker-entrypoint.sh \
 && find / -xdev -type f -perm /6000 -exec chmod a-s {} + \
 && mkdir /data && chown node:node /data && chmod 700 /data

# a new start from nothing, so that what was removed above is not kept in a lower layer either
FROM scratch
COPY --from=node-only / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    BIOPTIME_PROFILE=hosted \
    NODE_ENV=production
WORKDIR /app
COPY --from=build /src/apps/api/dist apps/api/dist
COPY --from=build /src/apps/dashboard/dist apps/dashboard/dist
COPY apps/api/media apps/api/media
COPY apps/home apps/home
USER node
# answers once the port is open: "starting" while the first start prepares the demo data, then the server itself
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/api/dist/server.mjs"]
