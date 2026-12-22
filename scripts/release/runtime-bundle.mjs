import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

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
