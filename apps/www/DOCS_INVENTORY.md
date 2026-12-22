# Codevisor documentation map

The public guides live in [content/docs](content/docs). Edit the MDX source and
its [navigation](content/docs/meta.json) together. Keep app workflows, server
administration, and client implementation details in their respective guides.
Use the app's labels for user actions and the protocol's names in HTTP examples.

## Where to check a change

Paths in this table are relative to the repository root.

| Guides                                                         | Check against                                                                                                                                                                                                                          |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Get started, installation, connect a machine                   | `apps/www/public/install.sh`, `apps/www/public/install.ps1`, `apps/www/src/components/header-kit.tsx`, `apps/server/src/cli`, the native app deployment targets                                                                        |
| Harnesses, accounts, and chats                                 | `apps/macos/Codevisor/Features/Settings`, `apps/macos/Codevisor/Features/Composer`, `packages/swift/CodevisorCore/Sources/CodevisorCore/Session`, `packages/harness-manager`                                                           |
| Projects, worktrees, workspaces, and review                    | `apps/macos/Codevisor/Features/Session/NewChat`, `apps/macos/Codevisor/Features/Panes`, `apps/macos/Codevisor/Features/Shortcuts/ShortcutCatalog.swift`, `packages/swift/CodevisorUI/Sources/CodevisorUI/Review`, `packages/worktrees` |
| Machines, mobile, and desktops                                 | `apps/ios/Codevisor/Features/Onboarding`, `apps/ios/Codevisor/Features/Home`, `apps/server/README.md`, `apps/server/WINDOWS.md`                                                                                                        |
| Sandboxes                                                      | `packages/sandboxes/src`, `apps/cloud/README.md`, `apps/cloud/src/sandboxes`, `apps/macos/Codevisor/Features/Settings/Sandboxes`                                                                                                       |
| Bots and automation                                            | `apps/macos/Codevisor/Features/BotList`, `apps/server/src/routes/bot-*.ts`, `packages/automation/resources/automation-skills`                                                                                                          |
| Plugins, skills, MCP                                           | `plugins/*/server.json`, the corresponding plugin implementation, `packages/plugins`, `packages/mcp`, `packages/skills`, `apps/server/src/routes/mcp-machine.ts`                                                                       |
| Server configuration, authentication, security, and operations | `apps/server/src/serve-boot.ts`, `apps/server/src/server-http.ts`, `apps/server/src/cli/support.ts`, `packages/db/src/paths.ts`, `packages/db/src/auth-service.ts`                                                                     |
| API concepts, events, terminals                                | `packages/api/src`, `apps/server/src/routes/sync-event-socket.ts`, `packages/machine-routes/src`, `packages/terminal/src`                                                                                                              |

Check release visibility before documenting new features. For example,
`plugins/sentry-integration/server.json` describes a feature-flagged alternative
to the default Sentry plugin. The Gmail guide is linked from the site footer
for OAuth verification. Keep the current app-password setup distinct from the
planned Google sign-in disclosures.

## How the reference is published

- `packages/api/src/openapi-endpoints.ts` lists operations. `openapi-schemas.ts`
  and `openapi-query-parameters.ts` supply the schemas and parameters.
  `openapi.ts` builds the experimental contract, tags, and operation IDs.
- `apps/www/src/lib/openapi.ts` loads that contract. `src/lib/source.ts` groups
  the generated pages under `api-reference` by tag. The navigation names
  `api-reference.mdx` explicitly to distinguish the guide from that directory.
  Preserve published paths if tags or operation IDs change.
- A route implemented in `apps/server/src/routes` or `packages/machine-routes`
  can exist outside OpenAPI. Examples include the terminal screen helper and
  single-skill read and edit routes. Label such helpers explicitly. OAuth
  callbacks, plugin view pages, and extension sockets support app flows.
- `src/lib/llm-text.ts` publishes the same page tree at `/docs/llms.txt` and the
  individual pages at `/docs.md` and `/docs/<slug>.md`. The hosted API playground
  stays disabled.

## Verify a docs change

Run `bun run --cwd apps/www typecheck` and `bun run dev:web` from the repo root.
Use the URL the dev runner prints. Check the affected path from `/docs` in a
browser, search by task, and follow cross-links and section links. Verify each
new guide appears in `/docs/llms.txt` and has a Markdown response. Check the
generated operation links from `/docs/api-reference` when the contract changes.
Existing redirects live in `apps/www/src/routes/docs/$.tsx`.
