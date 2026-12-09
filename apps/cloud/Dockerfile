FROM oven/bun:1.4.2 AS build
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
RUN bun run --cwd apps/cloud build:generated && bun run --cwd apps/cloud build:release

FROM node:24.21.0-slim
WORKDIR /app
COPY --from=build /repo/apps/cloud/dist ./dist
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/server.mjs"]
