import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const folder = fileURLToPath(new URL(".", import.meta.url))
const source = resolve(folder, "../../../server/dist/plugins/apps")
const load = (name) => import(join(source, `plugin-app-${name}.js`))

const [shell, openAi, size, styles] = await Promise.all(
  ["shell", "openai", "size", "styles"].map(load)
)

const boot = { hostContext: { theme: "dark" }, isStandIn: true }
const page = shell
  .appShellHtml(boot)
  .replace(shell.scriptJson(boot), () => "{{BOOT}}")
  .replace("color-scheme: dark", "color-scheme: {{THEME}}")

const contents = {
  SHELL_PAGE: page,
  SHIM_SCRIPT: openAi.openAiShimScript("{{GLOBALS}}"),
  SIZE_SCRIPT: size.contentSizeScript(),
  DESKTOP_STYLES: JSON.stringify(styles.appHostStyles("desktop")),
  MOBILE_STYLES: JSON.stringify(styles.appHostStyles("mobile"))
}

const constant = ([name, text]) => `const ${name}: str = r######"${text}"######`

writeFileSync(
  join(folder, "contents.blood"),
  `namespace server.plugins.apps\n\n${Object.entries(contents).map(constant).join("\n")}\n`
)
for (const [name, text] of Object.entries(contents)) console.log(`${name}: ${text.length}`)
