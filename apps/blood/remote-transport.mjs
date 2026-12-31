import { validAttentionChange } from "./attention.mjs"
import { cloneRequests } from "./clone-http.mjs"
import { relativeMutation } from "./relative-menu.mjs"
import { archiveMutation } from "./remote-archive-request.mjs"
import { remoteCheckouts } from "./remote-checkout.mjs"
import { directoryWrite } from "./remote-directories.mjs"
import { remoteFeedRoute } from "./remote-feed-route.mjs"
import { matchMachine } from "./remote-machine.mjs"
import { remoteRoute, remoteUploadLimit } from "./remote-routes.mjs"
import { remoteSettingsStatus, settingsRequests } from "./remote-settings.mjs"
import { remoteSession } from "./remote-side.mjs"
import { terminalMutation, terminalPaneRoute } from "./remote-terminal.mjs"
import { workspaceNameChange } from "./rename-workspace.mjs"
import { sandboxNavigation } from "./sandbox-navigation.mjs"
import { readChat, readJson, sessionWriter } from "./worktree-http.mjs"

function requireCurrent(value) {
  if (!value) throw new Error("Remote machine is unavailable.")
}

export async function remoteTransport(
  { info: local, keys, cloud, connect, signal: parent, verifyLocal, sandbox },
  target
) {
  const stop = new AbortController()
  const signal = AbortSignal.any([parent, stop.signal])
  const project = sandbox && sandboxNavigation(sandbox)
  requireCurrent(!!project === !!target.origin)
  let peer
  let info
  let opening
  let checked = 0

  async function current() {
    signal.throwIfAborted()
    await verifyLocal()
    await keys.connected(target)
    signal.throwIfAborted()
  }

  async function identify(connection) {
    const remote = matchMachine(local, target, await connection.get("info"))
    if (info) requireCurrent(remote.machineId === info.machineId && remote.kind === info.kind)
    return remote
  }

  async function open() {
    await current()
    const connection = await connect({ target, cloud, signal })
    try {
      const remote = await identify(connection)
      await current()
      requireCurrent(connection.active())
      info ??= remote
      peer = connection
      checked = performance.now()
    } catch (error) {
      connection.close()
      throw error
    }
  }

  function requireLive() {
    signal.throwIfAborted()
    requireCurrent(peer?.active())
  }

  async function checkMachine() {
    requireLive()
    const connection = peer
    try {
      await current()
      await identify(connection)
      requireCurrent(connection === peer && connection.active())
      checked = performance.now()
    } catch (error) {
      connection.close()
      throw error
    }
  }

  async function ready() {
    signal.throwIfAborted()
    if (!peer?.active()) {
      opening ??= open().finally(() => {
        opening = undefined
      })
      await opening
    } else if (performance.now() - checked > 5000) {
      await checkMachine()
    }
    requireLive()
  }

  async function send(path, options) {
    requireLive()
    if (options.settingsControl !== undefined) {
      requireCurrent(
        !sandbox &&
          remoteSettingsStatus(options.settingsControl, options.method, path, options.body)
      )
    } else if (options.remoteFeed) {
      requireCurrent(!sandbox && remoteFeedRoute(path, options.method))
    } else
      requireCurrent(
        remoteRoute(
          path,
          options.method,
          target.origin,
          options.remoteFolders === true,
          options.restoreFrom
        )
      )
    if (
      path === "sessions/wait" ||
      (path.startsWith("workspaces/") && (options.method === "PATCH" || path.endsWith("/archive")))
    ) {
      const body = JSON.parse(options.body)
      requireCurrent(
        !sandbox &&
          (workspaceNameChange(options.method, path, body) ||
            archiveMutation(options.method, path, body))
      )
    }
    if (/^sessions\/[\w-]+\/(unread|read)$/.test(path))
      requireCurrent(validAttentionChange(options.method, path, JSON.parse(options.body)))
    if (options.method !== "GET" && (path === "projects" || path === "fs/mkdir")) {
      requireCurrent(!sandbox && directoryWrite(options.method, path, JSON.parse(options.body)))
    }
    if (path === "terminals") requireCurrent(terminalMutation(path, options, sandbox))
    if (terminalPaneRoute(path) && !terminalMutation(path, options, sandbox)) {
      requireCurrent(!sandbox || path.split("/")[1] === sandbox.workspaceId)
      relativeMutation(options.method, path, JSON.parse(options.body))
    }
    if (
      (options.method === "PATCH" && /^sessions\/[\w-]+$/.test(path)) ||
      path.startsWith("agents/")
    ) {
      requireCurrent(!sandbox)
      relativeMutation(options.method, path, JSON.parse(options.body))
    }
    if (path === "sessions") {
      const bound = remoteCheckouts(info, target, sandbox).info
      requireCurrent(remoteSession(bound, await read("navigation"), JSON.parse(options.body)))
      requireLive()
    }
    const connection = peer
    const response = await connection.request(path, options)
    requireCurrent(connection === peer && peer.active())
    return response
  }

  async function read(path, limit, deadline, folders = false, remoteFeed = false) {
    const signals = deadline ? [signal, deadline] : [signal]
    const response = await send(path, {
      method: "GET",
      signal: AbortSignal.any(signals),
      ...(folders && { remoteFolders: true }),
      ...(remoteFeed && { remoteFeed: true })
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      throw Object.assign(new Error("Remote read failed."), { status: response.status })
    }
    const data = await readJson(response, limit ?? 16 * 1024 * 1024, true)
    return project && path === "navigation" ? project(data) : data
  }

  function get(path, deadline) {
    if (deadline instanceof AbortSignal)
      return read(path, 64 * 1024, deadline).catch(() => undefined)
    return read(path)
  }

  const write = sessionWriter(
    true,
    { signal },
    checkMachine,
    (path, deadline) => read(path, undefined, deadline),
    (path, request) =>
      send(path, path.startsWith("feed/") ? { ...request, remoteFeed: true } : request)
  )
  async function checkedChat(id) {
    const connection = peer
    const result = await readChat("sessions/" + id, get)
    requireCurrent(connection === peer)
    requireLive()
    return result
  }

  async function upload({ name, mimeType, sizeBytes }, body) {
    requireCurrent(
      Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 && sizeBytes <= remoteUploadLimit
    )
    await checkMachine()
    const response = await send("files?name=" + encodeURIComponent(name), {
      method: "POST",
      body,
      upload: { mimeType, sizeBytes },
      signal
    })
    if (response.status !== 201) {
      await response.body?.cancel()
      throw new Error("Upload declined")
    }
    const data = await readJson(response, 65536, true)
    await checkMachine()
    return data
  }

  async function download(id, preview, deadline, size) {
    requireCurrent(
      typeof preview === "boolean" && typeof id === "string" && /^[a-z0-9_-]{1,128}$/i.test(id)
    )
    await ready()
    return send("files/" + id, {
      method: "GET",
      signal: AbortSignal.any([signal, deadline]),
      download: preview ? "preview" : size
    })
  }

  function close() {
    stop.abort()
    peer?.close()
  }

  await ready()
  return {
    info,
    sandbox,
    ready,
    checkMachine,
    get,
    read,
    clone: sandbox
      ? undefined
      : cloneRequests(
          (path, options) => send(path, { ...options, remoteFolders: true }),
          signal,
          checkMachine
        ),
    updates: sandbox
      ? undefined
      : settingsRequests("updates", { ready, checkMachine, send, signal }),
    settings: sandbox
      ? undefined
      : {
          harnesses: settingsRequests("harnesses", { ready, checkMachine, send, signal }),
          projects: settingsRequests("projects", { ready, checkMachine, send, signal }),
          plugins: settingsRequests("plugins", { ready, checkMachine, send, signal })
        },
    feedGet: (path) => read(path, undefined, AbortSignal.timeout(12000), false, true),
    async restoreStream(from) {
      requireCurrent(!sandbox && Number.isSafeInteger(from) && from >= 0)
      await checkMachine()
      return send("events?since=" + from, {
        method: "GET",
        restoreFrom: from,
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
      })
    },
    folderListing: (path) => read(path, undefined, undefined, true),
    write,
    terminal(path) {
      requireLive()
      return peer.terminal(path)
    },
    image(path, size) {
      requireCurrent(
        path.startsWith("fs/file?") &&
          Number.isSafeInteger(size) &&
          size > 0 &&
          size <= 32 * 1024 * 1024
      )
      return send(path, { method: "GET", signal, download: size })
    },
    saveDocument(path, options) {
      requireCurrent(options.method === "PUT" && path.startsWith("fs/document?"))
      return send(path, options)
    },
    upload,
    download,
    checkedChat,
    close,
    signal,
    requireLive
  }
}
