# Runner image for `docker compose run --rm --build test|proof`: all workspaces, all dependencies.
# Build context is the repository root (see docker-compose.yml).
FROM node:22-bookworm-slim
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/payment-mock/package.json apps/payment-mock/
COPY apps/web/package.json apps/web/
COPY proof/package.json proof/
RUN npm ci
COPY . .
CMD ["npm", "test"]
