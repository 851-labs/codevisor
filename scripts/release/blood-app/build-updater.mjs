#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const repo = join(import.meta.dirname, "../../..")
const [destination] = process.argv.slice(2)
if (!destination) throw new Error("usage: build-updater.mjs <path of the program>")

const program = resolve(destination)
mkdirSync(dirname(program), { recursive: true })
execFileSync(
  process.execPath,
  [join(repo, "scripts/blood.mjs"), "build", "--release", "-o", program, "."],
  { cwd: join(repo, "apps/updater-blood"), stdio: "inherit" }
)
