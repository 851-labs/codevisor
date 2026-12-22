import { writeFile } from "node:fs/promises"

import { installationUrl } from "../dist/github-api.js"
import { eventTypes, ingress } from "../dist/github-events.js"
import { githubSkill } from "../dist/github-server.js"
import { githubTools } from "../dist/github-tools.js"
const { name, description } = githubSkill
const metadata = {
  bundled: "github",
  entry: "dist/main.js",
  ageRating: 4,
  accounts: {
    label: "GitHub account",
    oauth: {
      provider: "github-plugin",
      authorizeUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      scopes: [],
      client: "managed",
      redirectUrl: "https://cloud.codevisor.dev/oauth/plugins/callback",
      setupUrl: installationUrl
    },
    fields: []
  },
  capabilities: {
    tools: githubTools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      effects: tool.annotations.readOnlyHint ? "read" : "external-write"
    })),
    events: eventTypes.map((event) => ({ name: event.name, description: event.description })),
    skills: [{ name, description }],
    panes: [],
    ingress: [ingress]
  }
}
const manifest = {
  $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  name: "dev.codevisor/github",
  title: "GitHub",
  description:
    "Manage repositories, pull requests, reviews, issues and Actions. Wake agents when CI finishes.",
  version: "1.0.0",
  websiteUrl: "https://codevisor.dev",
  icons: [{ src: "https://github.com/github.png" }],
  repository: {
    url: "https://github.com/851-labs/codevisor",
    source: "github",
    subfolder: "plugins/github"
  },
  _meta: { "dev.codevisor/plugin": metadata }
}
await writeFile(
  new URL("../server.json", import.meta.url),
  JSON.stringify(manifest, null, 2) + "\n"
)
