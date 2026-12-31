import { saveDatabase } from "./database-save.js"

process.title = "codevisor-database-save"
process.stdin.resume()
process.stdin.on("end", () => process.exit(1))

const [filename, savedCopy] = process.argv.slice(2)

try {
  if (filename === undefined || savedCopy === undefined) {
    throw new Error("Expected: <database> <saved copy>")
  }
  await saveDatabase({ filename, savedCopy })
  process.exit(0)
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error), () =>
    process.exit(1)
  )
}
