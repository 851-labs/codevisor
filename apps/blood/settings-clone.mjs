import { safeProjectPath } from "./settings-projects.mjs"

const path = "projects/clone-settings"

function location(data) {
  const { baseFolder, defaultBaseFolder } = data ?? {}
  if (!safeProjectPath(baseFolder) || !safeProjectPath(defaultBaseFolder)) {
    throw new Error("Invalid clone location")
  }
  return { baseFolder, defaultBaseFolder }
}

function matches(data, expected) {
  const current = location(data)
  if (
    current.baseFolder !== expected.baseFolder ||
    current.defaultBaseFolder !== expected.defaultBaseFolder
  ) {
    throw new Error("The clone location changed.")
  }
}

export async function clonePanel({ get, write }) {
  if (!write) throw new Error("Read-only connection")
  const current = location(await get(path))
  return form(current)

  function form(saved, note, value = saved.baseFolder) {
    const { baseFolder, defaultBaseFolder } = saved

    async function save(folder) {
      if (folder !== null && !safeProjectPath(folder)) {
        return form(
          saved,
          "Choose a folder or enter an absolute path without a trailing slash.",
          folder
        )
      }
      const expected = { baseFolder: folder ?? defaultBaseFolder, defaultBaseFolder }
      const latest = location(await get(path))
      if (latest.baseFolder !== baseFolder || latest.defaultBaseFolder !== defaultBaseFolder) {
        return form(
          latest,
          "The setting changed elsewhere. Review this machine’s current location before editing it again."
        )
      }
      if (expected.baseFolder === baseFolder) return form(saved, "This folder is already in use.")
      matches(await write("PUT", path, { baseFolder: folder }, 200), expected)
      matches(await get(path), expected)
      return form(expected, "Saved. New clones on this machine will use this folder.")
    }

    return {
      title: "Clone Location",
      note:
        note ??
        "Choose where to clone new repositories on this machine. Existing projects stay where they are.",
      groups: [{ rows: [{ title: "Default folder", detail: defaultBaseFolder }] }],
      fields: [{ title: "Folder", key: "folder", value }],
      actions: [
        {
          title: "Reset to Default",
          disabled: baseFolder === defaultBaseFolder,
          confirm: "Use the default folder for new clones on this machine?",
          change: () => save(null)
        },
        {
          title: "Save",
          confirm: "Use the selected folder for new clones on this machine?",
          change: ({ folder }) => save(folder)
        }
      ]
    }
  }
}
