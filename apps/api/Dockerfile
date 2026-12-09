# Build context is the repository root (see docker-compose.yml).
FROM node:22-bookworm-slim AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/payment-mock/package.json apps/payment-mock/
COPY apps/web/package.json apps/web/
COPY proof/package.json proof/
RUN npm ci --workspace apps/api --include-workspace-root
COPY apps/api apps/api
RUN npm run build -w apps/api

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=build /repo/node_modules node_modules
COPY --from=build /repo/apps/api/package.json apps/api/package.json
COPY --from=build /repo/apps/api/dist apps/api/dist
COPY --chmod=755 apps/api/docker-entrypoint.sh apps/api/docker-entrypoint.sh
USER node
WORKDIR /repo/apps/api
CMD ["./docker-entrypoint.sh"]
