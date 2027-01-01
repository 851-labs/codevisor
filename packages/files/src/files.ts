import type { MirrorSourceHead } from "@codevisor/api"

import { createDocument, documentEntries, readDocument, saveDocument } from "./documents.js"
import { searchFileEntries } from "./file-search.js"
import {
  deleteItem,
  homeDirectory,
  listFolders,
  makeFolder,
  moveItem,
  pathInfo
} from "./folders.js"
import { mediaPreview, mediaSize } from "./media-previews.js"
import { makeMirrorStore } from "./mirror-store.js"
import { readTextWindow } from "./text-window.js"
import { archiveItem, readBytes, receiveFile } from "./transfers.js"
import {
  changedFileCount,
  commitSnapshot,
  ensureSnapshotRepo,
  hasCommit,
  packSince,
  takeSnapshot
} from "./workspace-snapshot.js"
import { shareSourceObjects, sourceCheckout } from "./workspace-source-head.js"

export const FILE_METHODS = [
  "applyMirror",
  "archiveItem",
  "changedFileCount",
  "commitSnapshot",
  "createDocument",
  "deleteItem",
  "documentEntries",
  "ensureSnapshotRepo",
  "hasCommit",
  "homeDirectory",
  "listFolders",
  "makeFolder",
  "mediaSize",
  "moveItem",
  "ownedMirrors",
  "packSince",
  "pathInfo",
  "prepareMirror",
  "preview",
  "readBytes",
  "readDocument",
  "readTextWindow",
  "receiveFile",
  "removeMirror",
  "saveDocument",
  "searchFiles",
  "shareSourceObjects",
  "sourceCheckout",
  "takeSnapshot",
  "writeMirror"
] as const

export type FileMethod = (typeof FILE_METHODS)[number]

export interface FileMachine {
  readonly previewCache: string
}

const fixedFiles = {
  applyMirror: (root: string, mirrorId: string, commit: string, head?: MirrorSourceHead) =>
    makeMirrorStore(root).apply(mirrorId, commit, head),
  archiveItem,
  changedFileCount,
  commitSnapshot,
  createDocument,
  deleteItem,
  documentEntries,
  ensureSnapshotRepo,
  hasCommit,
  homeDirectory,
  listFolders,
  makeFolder,
  mediaSize,
  moveItem,
  ownedMirrors: (root: string) => makeMirrorStore(root).owned(),
  packSince,
  pathInfo,
  prepareMirror: (root: string, mirrorId: string, name: string, owner: string) =>
    makeMirrorStore(root).prepare(mirrorId, name, owner),
  readBytes,
  readDocument,
  readTextWindow,
  receiveFile,
  removeMirror: (root: string, mirrorId: string) => makeMirrorStore(root).remove(mirrorId),
  saveDocument,
  searchFiles: searchFileEntries,
  shareSourceObjects,
  sourceCheckout,
  takeSnapshot,
  writeMirror: (root: string, mirrorId: string, offset: number, data: Buffer) =>
    makeMirrorStore(root).write(mirrorId, offset, data)
}

export const makeLocalFiles = (machine: FileMachine) =>
  ({
    ...fixedFiles,
    preview: (path: string, mimeType: string, version: string): Promise<Buffer> =>
      mediaPreview(path, mimeType, machine.previewCache, version)
  }) satisfies Record<FileMethod, (...args: never[]) => Promise<unknown>>

export type FileService = Readonly<ReturnType<typeof makeLocalFiles>>
