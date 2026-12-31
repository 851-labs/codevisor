import { folderOffice } from "./remote-folder-fixture.mjs"

export const notesUrl = "https://git.example/drawings/notes.git"

export function cloneOffice(data) {
  const site = folderOffice(data)
  const job = { requests: [], progress: true, site }
  data.cloneProject = async (method, route, body) => {
    job.requests.push({ method, route, ...(body && { body }) })
    if (method === "POST") {
      if (job.refused) return job.refused
      if (job.id || body.url !== notesUrl || route !== "projects/from-git?background=1")
        return { status: 409, value: { code: "in_progress" } }
      job.id = body.id
      job.path = site.home + "/" + (body.name || "notes")
      return job.submitted ?? { status: 202, value: { cloneId: job.id } }
    }
    if (!job.id || route !== "projects/from-git/" + job.id) return { status: 404, value: {} }
    if (method === "DELETE") {
      job.cancelled = true
      return { status: 204 }
    }
    if (job.cancelled) return { status: 422, value: { code: "cancelled" } }
    if (job.progress) {
      job.progress = false
      return {
        status: 202,
        value: { cloneId: job.id, progress: { stage: "receiving", percent: 46 } }
      }
    }
    if (!job.project) {
      site.folders.add(job.path)
      site.git.add(job.path)
      const project = site.register(job.path)
      project.id = job.id
      project.repoKey = "git.example/drawings/notes"
      project.repoUrl = notesUrl
      project.locations[0].id = job.id + "-location"
      project.locations[0].projectId = job.id
      job.project = project
    }
    return { status: 200, value: job.receipt?.(job.project) ?? job.project }
  }
  return job
}
