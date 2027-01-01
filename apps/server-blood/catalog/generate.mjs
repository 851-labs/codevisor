import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const folder = fileURLToPath(new URL(".", import.meta.url))
const runtime = new URL("../../../packages/agent-runtime/dist/", import.meta.url)
const { harnessCatalog } = await import(new URL("index.js", runtime))
const { installCommand, upgradeCommand } = await import(new URL("harness-install.js", runtime))
const windows = process.platform === "win32"

const details = ({ launch: _launch, ...definition }) => {
  if (!windows || !definition.installMethods) return definition
  return {
    ...definition,
    installMethods: definition.installMethods.map((method) =>
      method.kind !== "npm"
        ? method
        : {
            ...method,
            windowsInstall: installCommand(method, "win32"),
            windowsUpgrade: upgradeCommand(method, "win32")
          }
    )
  }
}
const arm = (definition) =>
  `        "${definition.id}" => r##"${JSON.stringify(details(definition))}"##,`

const ids = `pub const HARNESS_IDS: [str; ${harnessCatalog.length}] = [
${harnessCatalog.map(({ id }) => `    "${id}",`).join("\n")}
]

`
const source = `namespace server.catalog

${windows ? "" : ids}fn ${windows ? "windows_details_of" : "details_of"}(id: str) -> str {
    match id {
${harnessCatalog.map(arm).join("\n")}
        _ => "",
    }
}
`

writeFileSync(join(folder, windows ? "windows_details.blood" : "details.blood"), source)
