import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const folder = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(folder, "../../..")
const { harnessCatalog } = await import(join(repo, "packages/agent-runtime/dist/index.js"))

const details = ({ launch: _launch, ...definition }) => definition
const arm = (definition) =>
  `        "${definition.id}" => r##"${JSON.stringify(details(definition))}"##,`

const source = `namespace server.catalog

pub const HARNESS_IDS: [str; ${harnessCatalog.length}] = [
${harnessCatalog.map(({ id }) => `    "${id}",`).join("\n")}
]

fn details_of(id: str) -> str {
    match id {
${harnessCatalog.map(arm).join("\n")}
        _ => "",
    }
}
`

writeFileSync(join(folder, "details.blood"), source)
