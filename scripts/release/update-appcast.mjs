#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs"

const option = (name) => {
  const index = process.argv.indexOf(`--${name}`)
  return index < 0 ? undefined : process.argv[index + 1]
}
const required = (name) => {
  const value = option(name)
  if (!value) throw new Error(`--${name} is required`)
  return value
}
const escapeXML = (value) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")

const input = option("input")
const output = required("output")
const channel = required("channel")
const version = required("version")
const build = required("build")
const url = required("url")
const signature = required("signature")
const length = required("length")
const notesURL = required("release-notes-url")
const releasePageURL = required("release-page-url")
const fullReleaseNotesURL = required("full-release-notes-url")
const publicationDate = option("publication-date") ?? new Date().toUTCString()
const lastSwiftBuild = option("crosses-from")
if (!["alpha", "stable"].includes(channel)) throw new Error("channel must be alpha or stable")
if (!/^\d+$/.test(build) || !/^\d+$/.test(length))
  throw new Error("build and length must be integers")
if (lastSwiftBuild !== undefined && !/^\d+$/.test(lastSwiftBuild))
  throw new Error("crosses-from must be the build of the last Swift version")

const existing = input && existsSync(input) ? readFileSync(input, "utf8") : ""
const oldItems = [...existing.matchAll(/<item>[\s\S]*?<\/item>/g)]
  .map((match) => match[0])
  .filter((item) => !item.includes(`<sparkle:version>${escapeXML(build)}</sparkle:version>`))
const crossingElements =
  lastSwiftBuild === undefined
    ? ""
    : `
      <sparkle:minimumUpdateVersion>${lastSwiftBuild}</sparkle:minimumUpdateVersion>
      <codevisor:guarded>true</codevisor:guarded>`
const channelElement = channel === "alpha" ? "\n      <sparkle:channel>alpha</sparkle:channel>" : ""
const item = `    <item>
      <title>Codevisor ${escapeXML(version)}${channel === "alpha" ? " Alpha" : ""}</title>
      <link>${escapeXML(releasePageURL)}</link>
      <pubDate>${escapeXML(publicationDate)}</pubDate>
      <sparkle:version>${escapeXML(build)}</sparkle:version>
      <sparkle:shortVersionString>${escapeXML(version)}</sparkle:shortVersionString>${channelElement}
      <sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion>${crossingElements}
      <sparkle:releaseNotesLink>${escapeXML(notesURL)}</sparkle:releaseNotesLink>
      <sparkle:fullReleaseNotesLink>${escapeXML(fullReleaseNotesURL)}</sparkle:fullReleaseNotesLink>
      <enclosure url="${escapeXML(url)}" length="${length}" type="application/octet-stream" sparkle:edSignature="${escapeXML(signature)}" />
    </item>`
const items = keepNewestAndSteppingStones([item, ...oldItems])
const codevisorNamespace = items.some((each) => each.includes("<codevisor:"))
  ? ' xmlns:codevisor="https://codevisor.dev/xml-namespaces/updates"'
  : ""
const contents = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"${codevisorNamespace}>
  <channel>
    <title>Codevisor Updates</title>
    <link>https://updates.codevisor.dev/</link>
    <description>Codevisor updates</description>
${items.join("\n")}
  </channel>
</rss>
`
writeFileSync(output, contents)
console.log(`Updated ${output} with ${channel} build ${build}`)

function keepNewestAndSteppingStones(all) {
  const steppingStones = new Set(
    all.map((each) => elementOf(each, "sparkle:minimumUpdateVersion")).filter(Boolean)
  )
  return all.filter(
    (each, index) => index < 40 || steppingStones.has(elementOf(each, "sparkle:version"))
  )
}

function elementOf(text, name) {
  return new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1]
}
