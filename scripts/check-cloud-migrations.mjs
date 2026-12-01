#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const cloudRoot = fileURLToPath(new URL("../packages/cloud-db/", import.meta.url))
const migrationsRoot = join(cloudRoot, "drizzle")
const contractsFile = join(cloudRoot, "migration-contracts.json")

const breaking = [
  [/\bDROP\s+TABLE\b/i, "drops a table"],
  [/\bDROP\s+COLUMN\b/i, "drops a column"],
  [/\bRENAME\b/i, "renames a table or column"],
  [/\bALTER\s+COLUMN\b[\s\S]*\b(?:SET\s+DATA\s+)?TYPE\b/i, "changes a column type"],
  [/\bSET\s+NOT\s+NULL\b/i, "makes a column required"],
  [/\bDROP\s+DEFAULT\b/i, "drops a column default"],
  [/\bTRUNCATE\b/i, "truncates a table"],
  [/^\s*DELETE\s+FROM\b/i, "deletes rows"]
]

export function migrationProblems({ migrations, journalTags, contracts }) {
  const allowed = new Set(contracts.filter(hasReason).map((contract) => contract.migration))
  return [
    ...journalMismatches(migrations, journalTags),
    ...contracts.filter((contract) => !hasReason(contract)).map(missingReason),
    ...migrations
      .filter((migration) => !allowed.has(migration.tag))
      .flatMap((migration) => breakingStatements(migration))
  ]
}

function breakingStatements(migration) {
  const created = createdTables(migration.sql)
  return statements(migration.sql).flatMap((statement) => {
    const reason = breakingReason(statement, created)
    return reason === undefined ? [] : [`${migration.tag}: ${reason}: ${oneLine(statement)}`]
  })
}

function breakingReason(statement, created) {
  const match = breaking.find(([pattern]) => pattern.test(statement))
  if (match !== undefined) return match[1]
  if (/\bADD\s+COLUMN\b/i.test(statement) && requiredWithoutDefault(statement))
    return "adds a required column without a default"
  const tightened = tightenedTable(statement)
  if (tightened !== undefined && !created.has(tightened))
    return "adds a constraint or unique index to an existing table"
  return undefined
}

function requiredWithoutDefault(statement) {
  return /\bNOT\s+NULL\b/i.test(statement) && !/\bDEFAULT\b/i.test(statement)
}

function tightenedTable(statement) {
  const constraint = /ALTER\s+TABLE\s+"?(\w+)"?\s+ADD\s+CONSTRAINT/i.exec(statement)
  const unique = /CREATE\s+UNIQUE\s+INDEX\b[^;]*?\bON\s+"?(\w+)"?/i.exec(statement)
  return (constraint ?? unique)?.[1]
}

function createdTables(sql) {
  return new Set(
    [...sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi)].map((m) => m[1])
  )
}

function statements(sql) {
  return sql
    .split(/-->\s*statement-breakpoint|;/)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "")
}

function journalMismatches(migrations, journalTags) {
  const files = new Set(migrations.map((migration) => migration.tag))
  const journal = new Set(journalTags)
  return [
    ...[...files]
      .filter((tag) => !journal.has(tag))
      .map((tag) => `${tag}.sql is not in meta/_journal.json, so it would never run`),
    ...[...journal]
      .filter((tag) => !files.has(tag))
      .map((tag) => `meta/_journal.json lists ${tag}, which has no SQL file`)
  ]
}

function hasReason(contract) {
  return typeof contract.reason === "string" && contract.reason.trim().length > 0
}

function missingReason(contract) {
  return `migration-contracts.json: ${contract.migration} needs a reason`
}

function oneLine(statement) {
  return statement.replace(/\s+/g, " ").slice(0, 160)
}

function readMigrations() {
  return readdirSync(migrationsRoot)
    .filter((name) => name.endsWith(".sql"))
    .toSorted()
    .map((name) => ({
      tag: name.slice(0, -".sql".length),
      sql: readFileSync(join(migrationsRoot, name), "utf8")
    }))
}

function readJournalTags() {
  const journal = JSON.parse(readFileSync(join(migrationsRoot, "meta", "_journal.json"), "utf8"))
  return journal.entries.map((entry) => entry.tag)
}

function readContracts() {
  return JSON.parse(readFileSync(contractsFile, "utf8"))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = migrationProblems({
    migrations: readMigrations(),
    journalTags: readJournalTags(),
    contracts: readContracts()
  })
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) {
    console.error(
      "\nCloud migrations run before the new cloud deploys, so each one must keep the running cloud working.\nShip a breaking step in its own PR after no deployed code uses what it changes, and list it in packages/cloud-db/migration-contracts.json with a reason."
    )
    process.exit(1)
  }
  console.log("Cloud migrations are additive.")
}
