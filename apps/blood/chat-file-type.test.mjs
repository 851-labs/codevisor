import assert from "node:assert/strict"
import { test } from "node:test"

import { chatFileType } from "./chat-file-type.mjs"

const notes = Object.freeze({
  fileId: "a0ec045e-42a2-45cc-a973-85557eb6c84b",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 42,
  kind: "file"
})
const binary = "application/octet-stream"

test("plain documents and source files support preview with Blood or generic Swift metadata", () => {
  for (const [name, mimeType] of [
    ["Résumé + 月.TXT", "text/plain"],
    ["README", "text/plain"],
    ["server.log", "text/plain"],
    ["intro.md", "text/markdown"],
    ["outline.markdown", "text/x-markdown"],
    ["prices.csv", "text/csv"],
    ["counts.tsv", "text/tab-separated-values"],
    ["release.2.PDF", "application/pdf"],
    ["Button.swift", "text/x-swift"],
    ["main.swift", "text/plain"],
    ["view.blood", "text/plain"],
    ["data.json", "application/json"],
    ["changes.patch", "text/x-diff"],
    ["settings.yml", "application/yaml"]
  ]) {
    assert.equal(chatFileType({ ...notes, name, mimeType }), "preview", name)
    assert.equal(chatFileType({ ...notes, name, mimeType: binary }), "preview", name)
  }
})

test("documents, archives and recordings are save-only even with a generic MIME type", () => {
  for (const [name, mimeType] of [
    ["letter.rtf", "text/rtf"],
    ["draft.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["report.odt", "application/vnd.oasis.opendocument.text"],
    ["photos.ZIP", "application/zip"],
    ["sources.tar.gz", "application/gzip"],
    ["audio.mp3", "audio/mpeg"],
    ["voice.m4a", "audio/mp4"],
    ["sound.wav", "audio/x-wav"],
    ["clip.MOV", "video/quicktime"],
    ["film.mp4", "video/mp4"]
  ]) {
    assert.equal(chatFileType({ ...notes, name, mimeType }), "save", name)
    assert.equal(chatFileType({ ...notes, name, mimeType: binary }), "save", name)
  }
})

test("specific types must match the final extension and use canonical MIME syntax", () => {
  for (const [name, mimeType] of [
    ["report.txt", "application/pdf"],
    ["report.pdf", "text/plain"],
    ["report.txt", "text/markdown"],
    ["report.csv", "text/x-swift"],
    ["report.txt", "text/plain; charset=utf-8"],
    ["report.txt", "TEXT/PLAIN"],
    ["report.txt", "text/html"],
    ["report.txt", "image/png"],
    ["report.docx", "application/zip"],
    ["report.zip", "application/x-msdownload"],
    ["clip.mov", "video/mp4"],
    ["song.mp3", "audio/wav"]
  ]) {
    assert.equal(chatFileType({ ...notes, name, mimeType }), undefined, mimeType)
  }
})

test("images, active content, bundles and unknown files cannot opt in with a generic type", () => {
  for (const name of [
    "photo.png",
    "photo.heic",
    "chart.svg",
    "chart.svgz",
    "page.HTML",
    "page.htm",
    "page.webarchive",
    "page.mhtml",
    "site.url",
    "site.webloc",
    "site.inetloc",
    "readme.pdf.app",
    "tool.exe",
    "update.pkg",
    "disk.dmg",
    "run.command",
    "run.sh",
    "run.zsh",
    "run.bash",
    "run.ps1",
    "run.scpt",
    "run.js",
    "run.py",
    "action.workflow",
    "letter.rtfd",
    "macro.docm",
    "macro.xlsm",
    "book.epub",
    "data.bin",
    "notes",
    "notes.txt."
  ]) {
    for (const mimeType of ["text/plain", binary]) {
      assert.equal(chatFileType({ ...notes, name, mimeType }), undefined, name)
    }
  }
})

test("a matching upload type alone cannot authorize images or active formats", () => {
  for (const [name, mimeType] of [
    ["photo.png", "image/png"],
    ["icon.svg", "image/svg+xml"],
    ["page.html", "text/html"],
    ["run.sh", "application/x-sh"],
    ["run.js", "text/javascript"],
    ["page.mdx", "text/markdown"],
    ["book.epub", "application/epub+zip"]
  ]) {
    assert.equal(chatFileType({ ...notes, name, mimeType }), undefined, name)
  }
  assert.equal(chatFileType({ ...notes, kind: "image" }), undefined)
})

test("only visible public basenames within the UTF-8 filename limit are eligible", () => {
  assert.equal(chatFileType({ ...notes, name: "月".repeat(83) + "ab.txt" }), "preview")
  for (const name of [
    ".hidden.txt",
    " .hidden.txt",
    "notes.txt ",
    "../notes.txt",
    "folder\\notes.txt",
    "disk:notes.txt",
    "line\nfeed.txt",
    "nul\0.txt",
    "bad\ud800.txt",
    "line\u2028break.txt",
    "name\u202E.txt",
    "\u200B.txt",
    "月".repeat(84) + ".txt",
    "<codevisor-private>.txt",
    "&amp;lt;CoDe**Visor-quote.txt"
  ]) {
    assert.equal(chatFileType({ ...notes, name }), undefined, name)
  }
})

test("only exact lowercase UUIDv4 upload IDs are accepted", () => {
  for (const fileId of [
    notes.fileId.toUpperCase(),
    notes.fileId.replace("-45cc", "-15cc"),
    notes.fileId.replace("-a973", "-7973"),
    notes.fileId + "\n",
    "generated-" + "a".repeat(64),
    "local-id"
  ]) {
    assert.equal(chatFileType({ ...notes, fileId }), undefined, fileId)
  }
})

test("upload byte counts include empty files and exactly 500 MiB", () => {
  const limit = 500 * 1024 * 1024
  assert.equal(chatFileType({ ...notes, sizeBytes: 0 }), "preview")
  assert.equal(chatFileType({ ...notes, sizeBytes: limit }), "preview")
  for (const sizeBytes of [-1, 1.5, NaN, Infinity, "42", limit + 1]) {
    assert.equal(chatFileType({ ...notes, sizeBytes }), undefined)
  }
})

test("only plain upload references with five own data fields qualify", () => {
  assert.equal(chatFileType(notes), "preview")
  const { fileId, ...missingId } = notes
  for (const ref of [
    null,
    undefined,
    "notes.txt",
    Object.assign([], notes),
    missingId,
    Object.assign(Object.create({ fileId }), missingId),
    { ...notes, kind: "document" },
    { ...notes, private: true },
    { ...notes, path: "/private/notes.txt" },
    { ...notes, [Symbol("metadata")]: true },
    Object.defineProperty({ ...notes }, "hidden", { value: true }),
    Object.defineProperty({ ...notes }, "name", { get: () => assert.fail("read a getter") })
  ]) {
    assert.equal(chatFileType(ref), undefined)
  }
})
