import assert from "node:assert/strict"

export const fileIds = Object.freeze([
  "b558a598-7492-4583-8923-a51690ff023e",
  "76ce52cf-19a1-4754-ace6-e93f0f52d378"
])

export const attachments = Object.freeze([
  Object.freeze({
    fileId: "45e20a6a-74b8-4375-aa42-a674863931c7",
    name: "diagram.png",
    mimeType: "image/png",
    sizeBytes: 2400,
    kind: "image"
  }),
  Object.freeze({
    fileId: "cb14ccea-a27d-4277-9108-5b5435456ea1",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 48,
    kind: "file"
  })
])

export function stagedFiles() {
  const uploads = []
  return {
    uploads,
    valid: (ids) => ids.length > 0 && ids.every((id) => fileIds.includes(id)),
    async upload(ids) {
      uploads.push([...ids])
      return Object.freeze(ids.map((id) => attachments[fileIds.indexOf(id)]))
    }
  }
}

export async function duringUpload(files, send, inspect) {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const upload = files.upload
  files.upload = async (ids) => {
    files.upload = upload
    entered.resolve(ids)
    await release.promise
    return upload(ids)
  }

  const flight = send()
  try {
    assert.deepEqual(await Promise.race([entered.promise, flight]), fileIds)
    await inspect()
  } finally {
    release.resolve()
    await flight
  }
  return flight
}
