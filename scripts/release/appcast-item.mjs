#!/usr/bin/env node
import { readFileSync } from "node:fs"

const [feed, build] = process.argv.slice(2)
if (build === undefined) throw new Error("usage: appcast-item.mjs <appcast.xml> <build>")

const item = [...readFileSync(feed, "utf8").matchAll(/<item>[\s\S]*?<\/item>/g)]
  .map(([text]) => text)
  .find((text) => text.includes(`<sparkle:version>${build}</sparkle:version>`))
if (item === undefined) throw new Error(`Build ${build} isn't in ${feed}`)

const version = /<sparkle:shortVersionString>([^<]+)</.exec(item)?.[1]
const url = /<enclosure url="([^"]+)"/.exec(item)?.[1]
if (version === undefined || url === undefined) throw new Error(`Build ${build} has no download`)
console.log(version, url)
