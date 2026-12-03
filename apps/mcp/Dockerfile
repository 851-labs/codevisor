FROM oven/bun:1.4.2 AS build
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
RUN bun run --cwd apps/mcp build
RUN mkdir -p /out/node_modules \
  && cp -RL node_modules/.bun/quickjs-emscripten@*/node_modules/. /out/node_modules/ \
  && cp -RL node_modules/.bun/@jitl+quickjs-ng-wasmfile-release-sync@*/node_modules/. /out/node_modules/ \
  && cp -R packages/automation/resources/automation-skills /out/skills \
  && cp apps/mcp/dist/server.mjs apps/mcp/dist/server.mjs.map /out/

FROM node:24.21.0-slim
WORKDIR /app
COPY --from=build /out ./
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 SKILLS_DIR=/app/skills DATA_DIR=/tmp/codevisor-hosted-mcp
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "server.mjs"]
