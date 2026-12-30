import { readFileSync } from "node:fs"
export const accountId = "cafecafe-1234-4abc-9def-0123456789ab"
export const hooks = "https://cloud.codevisor.dev/hooks/i/"
export const inbox = Buffer.from("synthetic-inbox!").toString("base64url")
const plugins = new URL("../../plugins/", import.meta.url)

export function catalog(slug) {
  const file = new URL(slug + "/server.json", plugins)
  const server = JSON.parse(readFileSync(file, "utf8"))
  const { accounts, capabilities } = server._meta["dev.codevisor/plugin"]
  return {
    id: server.name,
    name: server.title,
    version: server.version,
    description: server.description,
    publisher: "dev.codevisor",
    source: "first-party",
    transport: "stdio",
    install: { kind: "bundled" },
    accounts,
    capabilities
  }
}

export function resolve(entry, hook = hooks + inbox) {
  const guide = structuredClone(entry.accounts.guide)
  for (const step of guide.steps) {
    step.fields ??= []
    if (!step.link) continue
    const { title, url, query } = step.link
    const target = new URL(url)
    const params = [...target.searchParams]
    if (query) {
      const json = JSON.stringify(query.manifest_json).replace("{{ingress.slack}}", () => hook)
      params.push(["manifest_json", json])
    }
    target.search = params
      .map(([key, value]) => key + "=" + encodeURIComponent(value))
      .join("&")
      .replaceAll("%7B%7Bfields.email%7D%7D", "{{fields.email}}")
    step.link = { title, url: target.href }
  }
  return { ...guide, accountId }
}
