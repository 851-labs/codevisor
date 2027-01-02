import { readdir } from "node:fs/promises"

import { HttpFailure } from "../server-context.js"

const unreadableMessages: Readonly<Record<string, string>> = {
  EACCES: "Codevisor can’t read this folder. Change its permissions, then add the project again.",
  EPERM:
    process.platform === "darwin"
      ? "macOS doesn’t let Codevisor read this folder. Allow it in System Settings under Privacy & Security, Files & Folders, then add the project again."
      : "Codevisor can’t read this folder. Change its permissions, then add the project again."
}

export const requireReadableFolder = async (folderPath: string): Promise<void> => {
  const code = await readdir(folderPath).then(
    () => undefined,
    (cause: NodeJS.ErrnoException) => cause.code
  )
  const message = unreadableMessages[code ?? ""]
  if (message !== undefined) throw new HttpFailure(403, message, "permission_denied")
}
