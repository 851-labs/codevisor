import { spawnSync } from "node:child_process"
import { dirname, extname, join } from "node:path"
import { pathToFileURL } from "node:url"

const ROOT = join(import.meta.dirname, "..")
const FINDING = /^([^\s:]+)(:?).*\[[a-z]+\]$/
const MANIFEST = "/package.blood"
const SUMMARY = /^style: /m
const CLEAN = 0

export function findingsIn(output, changed) {
  const places = new Set([...changed, ...changed.map((path) => dirname(path))])
  return output.split(/\r?\n/).filter((line) => places.has(placeOf(line)))
}

export function hasFinished({ status, output }) {
  return status === CLEAN || SUMMARY.test(output)
}

function placeOf(line) {
  const [, named, colon] = FINDING.exec(line) ?? []
  if (named === undefined) return undefined
  if (named.endsWith(MANIFEST)) return dirname(named)

  const isTypeOfPackage = colon === ":" && extname(named) === ""
  return isTypeOfPackage ? dirname(named) : named
}

function runStyle() {
  const { status, stdout, stderr } = spawnSync("sh", ["b", "style"], {
    cwd: ROOT,
    encoding: "utf8"
  })
  return { status, output: `${stdout}${stderr}` }
}

function check(changed) {
  const result = runStyle()
  if (!hasFinished(result)) {
    console.error(result.output)
    return 1
  }

  const findings = findingsIn(result.output, changed)
  if (findings.length === 0) return 0

  console.error([...findings, "./b style --help says what is meant"].join("\n"))
  return 1
}

const isProgram = import.meta.url === pathToFileURL(process.argv[1]).href
if (isProgram) process.exitCode = check(process.argv.slice(2))
