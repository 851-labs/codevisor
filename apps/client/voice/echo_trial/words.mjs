import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const wordsOf = (text) =>
  text
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/[^a-z' ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)

export function arrived(said, heard) {
  let row = new Uint16Array(heard.length + 1)
  for (const word of said) {
    const next = new Uint16Array(heard.length + 1)
    for (let j = 1; j <= heard.length; j++)
      next[j] = word === heard[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1])
    row = next
  }
  return row[heard.length]
}

const pairs = (words) => words.slice(1).map((word, i) => `${words[i]} ${word}`)

export function foreign(other, heard) {
  const theirs = new Set(pairs(other))
  return pairs(heard).filter((pair) => theirs.has(pair)).length
}

function main([person, bot, ...calls]) {
  if (calls.length === 0) {
    console.error("usage: node words.mjs PERSON.txt BOT.txt SENT.txt...")
    process.exitCode = 2
    return
  }
  const [said, other] = [person, bot].map((file) => wordsOf(readFileSync(file, "utf8")))
  for (const call of calls) {
    const heard = wordsOf(readFileSync(call, "utf8"))
    console.log(
      `${call}: ${arrived(said, heard)} of ${said.length} words of the person arrived, and ${foreign(other, heard)} pairs of words of the bot got in.`
    )
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2))
