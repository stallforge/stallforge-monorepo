# Build stage: the monorepo root lockfile and workspace packages (see tools/image-context.mjs).
# Base image pinned by exact Node 26 patch and digest read from the registry.
FROM node:26.13.0-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072 AS build
WORKDIR /srv
COPY . /srv/
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# The admin is built before the image context is made. Its output becomes the folder the runtime serves by default;
# the admin sources and any test tooling stay out of the image.
RUN test -f /srv/packages/admin/dist/index.html \
    && mv /srv/packages/admin/dist /srv/packages/runtime/admin \
    && rm -rf /srv/packages/admin

FROM node:26.13.0-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072
ENV NODE_ENV=production
COPY --from=build /srv /srv
RUN mkdir -p /data && chown node:node /data && chmod 0700 /data && rm -f /srv/Dockerfile /srv/.dockerignore
WORKDIR /srv/packages/runtime
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "src/ops/healthcheck.mjs"]
ENTRYPOINT ["node", "src/container.mjs"]
CMD ["serve"]
