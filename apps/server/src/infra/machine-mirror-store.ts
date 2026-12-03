import type { FileService, MirrorStore } from "@codevisor/files"

export const machineMirrorStore = (files: FileService, root: string): MirrorStore => ({
  prepare: (mirrorId, name, owner) => files.prepareMirror(root, mirrorId, name, owner),
  write: (mirrorId, offset, data) => files.writeMirror(root, mirrorId, offset, data),
  apply: (mirrorId, commit, head) => files.applyMirror(root, mirrorId, commit, head),
  remove: (mirrorId) => files.removeMirror(root, mirrorId),
  owned: () => files.ownedMirrors(root)
})
