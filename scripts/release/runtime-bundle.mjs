import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

export const serverExternals = [
  "@1password/sdk",
  "@anthropic-ai/claude-agent-sdk",
  "@jitl/quickjs-ng-wasmfile-release-sync",
  "@napi-rs/canvas",
  "better-sqlite3",
  "cbor-x",
  "ffmpeg-static",
  "imapflow",
  "jsonc-parser",
  "node-pty",
  "pdfjs-dist",
  "playwright",
  "quickjs-emscripten",
  "sharp",
  "ws"
]

export const workerEntries = [
  "packages/agent-runtime/dist/ndjson-worker.js",
  "packages/files/dist/pdf-preview-worker.js",
  "packages/automation/dist/browser-pdf-text-worker.js",
  "packages/worktrees/dist/tree-copy-main.js",
  "packages/db/dist/database-save-main.js"
]

export const bundledPlugins = (root) => {
  const entries = []
  for (const name of readdirSync(join(root, "plugins"))) {
    const descriptor = "plugins/" + name + "/server.json"
    const path = join(root, descriptor)
    if (!existsSync(path)) continue

    const meta = JSON.parse(readFileSync(path, "utf8"))._meta?.["dev.codevisor/plugin"]
    if (!meta?.bundled || meta.devOnly) continue
    const entry = "plugins/" + name + "/" + (meta.entry ?? "dist/main.js")
    entries.push({ descriptor, entry })
  }
  return entries
}

export const bundledProviders = (root) => ({
  name: "bundled-providers",
  setup(builder) {
    builder.onResolve({ filter: /^@earendil-works\/pi-ai\/providers\/all$/ }, ({ namespace }) => {
      if (namespace === "bundled-providers") return undefined
      return { path: "providers", namespace: "bundled-providers" }
    })
    builder.onLoad({ filter: /.*/, namespace: "bundled-providers" }, () => ({
      resolveDir: root,
      contents: `
        import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth"
        export { builtinProviders } from "@earendil-works/pi-ai/providers/all"
        registerBunOAuthFlows()
      `
    }))
  }
})

export const workspaceResources = (outdir) => ({
  name: "workspace-resources",
  setup(builder) {
    builder.onLoad({ filter: /\.[cm]?js$/ }, ({ path }) => {
      if (path.includes(sep + "node_modules" + sep)) return undefined
      const source = readFileSync(path, "utf8")
      if (!source.includes("import.meta.url")) return undefined
      const location = JSON.stringify(relative(outdir, path).split(sep).join("/"))
      return {
        contents: source.replaceAll("import.meta.url", `new URL(${location},import.meta.url).href`)
      }
    })
  }
})

const packageAt = (root, from, name) => {
  let directory = from
  for (;;) {
    const candidate = join(directory, "node_modules", name)
    if (existsSync(join(candidate, "package.json"))) return candidate
    if (directory === root) return undefined
    directory = dirname(directory)
  }
}

export const runtimePackages = (directoryRoot, external) => {
  const root = resolve(directoryRoot)
  const keep = new Set(external.map((name) => join(root, "node_modules", name)))
  for (const directory of keep) {
    const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
    const dependencies = {
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies
    }
    for (const name of Object.keys(dependencies)) {
      if (name.startsWith("@anthropic-ai/claude-agent-sdk-")) continue
      const dependency = packageAt(root, directory, name)
      if (dependency) keep.add(dependency)
    }
  }
  return keep
}
