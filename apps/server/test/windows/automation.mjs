import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { copyFile, readdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import ffmpeg from "ffmpeg-static"
import sharp from "sharp"

import { checkHover, checkPreview } from "./screen.mjs"

export async function checkAutomation(api, url, directory, data, desktop) {
  await checkSkillImport(api, directory)
  const issued = await api("mcp-gateways", { clientName: "Windows smoke test" })
  const client = new Client({ name: "windows-smoke", version: "1" })
  const transport = new StreamableHTTPClientTransport(new URL(issued.url), {
    requestInit: { headers: { Authorization: "Bearer " + issued.bearerToken } }
  })
  await client.connect(transport)
  const cell = async (tool, code) => {
    const script =
      "async () => machines.current.tools[" +
      JSON.stringify(tool + ".js") +
      "]({code:" +
      JSON.stringify(code) +
      "})"
    const result = await client.callTool(
      { name: "execute", arguments: { description: "Check Windows " + tool, code: script } },
      undefined,
      { timeout: 90000 }
    )
    const text = result.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n")
    assert.ok(!result.isError, text.slice(-500))
    return { text, image: result.content.find((b) => b.type === "image") }
  }
  try {
    await checkBrowser((code) => cell("browser", code))
    if (desktop) await checkEditor(url, directory, data, (code) => cell("computer", code))
  } finally {
    try {
      await transport.terminateSession()
    } finally {
      await client.close()
    }
  }
}

async function checkSkillImport(api, directory) {
  const name = "windows-zip"
  const content = "---\nname: windows-zip\ndescription: Windows test\n---\nExample\n"
  await writeFile(join(directory, "SKILL.md"), content)
  execFileSync(
    join(process.env.SystemRoot, "System32", "tar.exe"),
    ["-a", "-cf", "skill.zip", "SKILL.md"],
    {
      cwd: directory,
      windowsHide: true
    }
  )
  const zip = await readFile(join(directory, "skill.zip"))
  const index = JSON.stringify({ skills: [{ name, type: "archive", url: "skill.zip" }] })
  const web = createServer((req, res) => res.end(req.url.endsWith("/skill.zip") ? zip : index))
  web.listen(0, "127.0.0.1")
  await once(web, "listening")
  try {
    const source = "http://127.0.0.1:" + web.address().port
    const result = await api("skills/import-remote", { source })
    assert.ok(result.skills.some((skill) => skill.name === name))
    assert.equal((await api("skills/" + name)).content, content)
    console.log("ZIP skill import passed")
  } finally {
    web.close()
    web.closeAllConnections()
  }
}

async function checkBrowser(run) {
  const web = createServer((_, res) => {
    res.setHeader("Content-Type", "text/html")
    res.end(
      "<h1>Codevisor managed tab</h1><button onclick=\"this.textContent='Clicked successfully'\">Test button</button>"
    )
  })
  web.listen(0, "127.0.0.1")
  await once(web, "listening")
  try {
    const url = "http://127.0.0.1:" + web.address().port + "/"
    const page = await run(`
      await browser.use_backend({backend:"managed"})
      var tab = await browser.tabs.new()
      try {
        await tab.goto(${JSON.stringify(url)})
        browser.write(await tab.getAXState())
      } finally { await tab.close() }
    `)
    assert.match(page.text, /Codevisor managed tab/)
    assert.match(page.text, /Test button/)
    console.log("Managed browser and accessibility passed")
  } finally {
    web.close()
    web.closeAllConnections()
  }
}

async function checkEditor(url, directory, data, run) {
  const compiler = join(
    process.env.SystemRoot,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "csc.exe"
  )
  const editor = join(directory, "CodevisorEditor.exe")
  execFileSync(
    compiler,
    [
      "/nologo",
      "/target:winexe",
      "/out:" + editor,
      fileURLToPath(new URL("./Editor.cs", import.meta.url))
    ],
    { windowsHide: true }
  )
  const protectedEditor = join(directory, "Bitwarden fixture.exe")
  await copyFile(editor, protectedEditor)
  try {
    const protectedApp = await run(
      "try { await computer.getApp(" +
        JSON.stringify(protectedEditor) +
        ", { emit:false, screenshot:false }) } catch (e) { computer.write(e.message) }"
    )
    assert.match(protectedApp.text, /protected/)
    const initial = await run("var app=await computer.getApp(" + JSON.stringify(editor) + ")")
    assert.ok(initial.image, initial.text.slice(-300))
    const image = await sharp(Buffer.from(initial.image.data, "base64")).metadata()
    assert.ok(image.width >= 400 && image.height >= 150)
    const icon = await fetch(url + "/v1/tool-icons/app?bundleId=" + encodeURIComponent(editor))
    assert.equal(icon.status, 200)
    assert.ok((await sharp(Buffer.from(await icon.arrayBuffer())).metadata()).width > 0)
    const first = await run(`
      var edit=(await app.find({role:"Edit"})).matches[0].index
      await app.setValue(edit,"First observation")
      computer.write((await app.getAXState({disableDiff:true})).text)
    `)
    assert.match(first.text, /First observation/)
    await checkHover(url, editor)
    await checkPreview(data, editor, image)
    const started = await run(
      "var video=await app.startRecording({fps:8,max_duration_seconds:12,show_cursor:false}); computer.write(await video.status())"
    )
    assert.match(started.text, /recording/)
    await delay(500)
    const typed = await run(`
      await app.pressKey("ctrl+a")
      await app.typeText("Changed with Unicode ✓")
      computer.write((await app.waitFor({text:"Changed with Unicode ✓", timeout_ms:4000})).text)
    `)
    assert.match(typed.text, /Changed with Unicode ✓/)
    await delay(600)
    const stopped = await run("computer.write(await video.stop())")
    assert.match(stopped.text, /stopped/)
    assert.doesNotMatch(stopped.text, /attachmentError/)
    const recordings = join(data, "computer-use-recordings")
    const name = (await readdir(recordings)).find((file) => file.endsWith(".mp4"))
    assert.ok(name, "Missing window recording")
    const frames = execFileSync(
      ffmpeg,
      ["-v", "error", "-i", join(recordings, name), "-f", "framemd5", "-"],
      { encoding: "utf8", windowsHide: true }
    )
    const hashes = frames
      .split(/\r?\n/)
      .filter((line) => line.startsWith("0,"))
      .map((line) => line.split(",").at(-1))
    assert.ok(hashes.length >= 3 && new Set(hashes).size > 1, "The video must show the edit")
    console.log("Computer Use, window screenshot, text input and video playback passed")
  } finally {
    await writeFile(protectedEditor + ".stop", "")
    await writeFile(editor + ".stop", "")
  }
}
