# Build context is the repository root (see docker-compose.yml).
FROM node:22-bookworm-slim AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/payment-mock/package.json apps/payment-mock/
COPY apps/web/package.json apps/web/
COPY proof/package.json proof/
RUN npm ci --workspace apps/payment-mock --include-workspace-root
COPY apps/payment-mock apps/payment-mock
RUN npm run build -w apps/payment-mock

# The mock has no runtime dependencies: only compiled output and its package.json ("type": "module").
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /repo/apps/payment-mock
COPY --from=build /repo/apps/payment-mock/package.json package.json
COPY --from=build /repo/apps/payment-mock/dist dist
USER node
CMD ["node", "dist/main.js"]
