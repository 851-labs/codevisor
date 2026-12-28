import { lstatSync, realpathSync } from "node:fs"
import { basename } from "node:path"

import { containingCheckout } from "./documents.mjs"
import { imageFile, readWorkspaceImage } from "./workspace-image.mjs"
import { projectNavigation, workspaceTabLimit } from "./workspaces.mjs"

const prefix = "@workspace-picture:"

export function installImageTab(frame, inspector, workspaces, routes) {
  const [name] = frame["open-image"]
  const route = routes.get(frame.tab)
  const owner = workspaces.find((w) => w.id === route?.workspaceId)
  if (
    !route?.path ||
    !owner ||
    owner.archived ||
    owner.tabs.length >= workspaceTabLimit ||
    !owner.tabs.some((tab) => tab.id === frame.tab && tab.kind === "file") ||
    !imageFile(name)
  ) {
    throw new Error("Choose a visible image next to an active workspace file.")
  }
  anchorIdentity(route.path)
  owner.tabs.push(inspector.siblingImage(route, name))
}

function anchorIdentity(path) {
  const meta = lstatSync(path, { bigint: true })
  if (realpathSync.native(path) !== path || !meta.isFile() || meta.nlink !== 1n)
    throw new Error("The file changed.")
  return [meta.dev, meta.ino, meta.size, meta.ctimeNs, meta.mtimeNs].join(":")
}

export function inspectorImages({ inspector, routes, info, get, port, signal, frame, verifyTab }) {
  let beforePublish
  async function open(command) {
    const id = command.slice(prefix.length)
    const { source, path } = inspector.imageSource(id, routes)
    const { root } = source
    const sibling = frame?.["open-image"] !== undefined
    if (sibling && (source.id !== frame.tab || basename(path) !== frame["open-image"][0]))
      throw new Error("The selected image is unavailable.")
    const anchor = sibling && anchorIdentity(source.path)
    const version = frame && anchorIdentity(path)
    async function verify() {
      const listing = await get("navigation")
      const fresh = projectNavigation(info, listing)
      verifyTab(source, fresh.routes.get(source.id))
      const ws = listing.workspaces.find((item) => item.id === source.workspaceId)
      const checkout = containingCheckout(path, ws, listing.checkouts ?? [])
      if (
        !checkout ||
        checkout.id !== source.checkout ||
        checkout.path !== root ||
        checkout.createdAt !== source.checkoutCreated ||
        (frame && anchorIdentity(path) !== version) ||
        (sibling &&
          (anchorIdentity(source.path) !== anchor ||
            listing.panes.some(
              (p) => p.workspaceId === ws.id && p.paneType === "file" && p.resourceId === path
            )))
      ) {
        throw new Error("The selected checkout changed.")
      }
    }
    const image = await readWorkspaceImage({
      root,
      path,
      verify,
      download(file) {
        const url = new URL("/v1/fs/file", "http://127.0.0.1:" + port)
        url.searchParams.set("path", file)
        return fetch(url, {
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
        })
      }
    })
    if (frame) beforePublish = verify
    return image
  }
  return { open, verify: () => beforePublish?.() }
}
