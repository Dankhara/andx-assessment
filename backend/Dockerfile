# Build context: repository root.
# Stage 1: compile the contract (artifact consumed by the deploy seed).
FROM ghcr.io/foundry-rs/foundry:v1.4.0 AS contracts
USER root
WORKDIR /contracts
COPY contracts/foundry.toml ./
COPY contracts/lib ./lib
COPY contracts/src ./src
RUN forge build --skip test

# Stage 2: backend (API, indexer, seeds, DSA adapter, tests).
FROM node:22.20.0-alpine
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend/tsconfig.json backend/vitest.config.ts ./
COPY backend/src ./src
COPY backend/bench ./bench
COPY backend/test ./test
RUN npm run build
COPY --from=contracts /contracts/out/AndxVault.sol/AndxVault.json /app/artifacts/AndxVault.json
COPY fixtures /app/fixtures
COPY load/accounts.json /app/load/accounts.json
ENV NODE_ENV=production ARTIFACT_PATH=/app/artifacts/AndxVault.json ACCOUNTS_PATH=/app/load/accounts.json
USER node
CMD ["node", "dist/src/api/main.js"]
