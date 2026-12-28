import { validateFlags } from "../desktop/dev-settings.mjs"
import { openFolder, sharedFlags, singleFlag } from "./frame-actions.mjs"
import { selectedTab } from "./launch-tab.mjs"
import { pixels } from "./picture-wire.mjs"
import { imageFile } from "./workspace-image.mjs"

const allowed = new Set([...sharedFlags, "tab", "no-build", "variant", "inspector", "open-image"])
const file = /^file:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

export function validateImage(values, tokens) {
  const names = values["open-image"]
  if (names === undefined) return
  if (tokens) validateFlags(tokens, "--open-image", allowed)
  imageFlags(values)
  if (!Array.isArray(names) || names.length !== 1 || !imageFile(names[0]))
    throw new Error("Choose one visible PNG, JPG, JPEG or WebP filename with --open-image.")
}

function imageFlags(values) {
  const incompatible = Object.keys(values).find((k) => values[k] != null && !allowed.has(k))
  if (incompatible) throw new Error("An image frame cannot use --" + incompatible + ".")
  if (!singleFlag(values.worktree) || typeof values.tab !== "string" || !file.test(values.tab))
    throw new Error("Choose one --worktree --tab file:<pane UUID> for an image frame.")
}

export function imageSelected(values, navigation) {
  if (values["open-image"]) return true
  if (!values.tab?.startsWith("file:")) return false
  return navigation.workspaces?.some((w) => w.tabs?.some((t) => t.id === values.tab && t.raster))
}

export async function imageFrame(values, frame, open) {
  imageFlags(values)
  const anchor = selectedTab(values, frame.navigation)
  const owners = frame.navigation.workspaces.filter((w) => !w.archived && w.tabs.includes(anchor))
  if (owners.length !== 1 || !anchor.folder || anchor.temporary || anchor.kind !== "file")
    throw new Error("The selected image needs a local checkout.")
  let tab = anchor
  if (values["open-image"]) {
    const candidates = owners[0].tabs.filter(
      (t) => t.temporary && t.folder === anchor.folder && t.title === values["open-image"][0]
    )
    if (candidates.length !== 1 || !/^preview:\d{1,4}$/.test(candidates[0].id))
      throw new Error("The selected image is unavailable.")
    tab = candidates[0]
  }
  if (!tab.raster || tab.unsupported || !imageFile(tab.title) || tab.kind !== "file")
    throw new Error("Choose a supported image file.")
  const image = await open("@workspace-picture:" + tab.id)
  pixels(image)
  const result = { ...frame, page: { route: tab.id, ok: true }, image }
  if (values.inspector) result.folder = await openFolder(tab.folder, open)
  return result
}
