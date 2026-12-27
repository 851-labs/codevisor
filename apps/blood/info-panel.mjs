import { isDeepStrictEqual } from "node:util"

import { projectDetails, workspaceDetails } from "./details.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

export function readDetails(id, inspector, info, get) {
  return verifiedDetails(id, get, async () => {
    const listing = await get("navigation")
    const routes = projectNavigation(info, listing).routes
    const owner = inspector.owner(id.slice(5), routes)
    return { listing, owner }
  })
}

function identity({ owner, listing }) {
  const session = owner.session && unique(listing.sessions).find((row) => row.id === owner.session)
  const workspace = unique(listing.workspaces).find((row) => row.id === owner.workspace)
  const checkoutId = owner.checkout ?? session?.checkoutId ?? workspace?.defaultCheckoutId
  const checkout = unique(listing.checkouts ?? []).find((row) => row.id === checkoutId)
  const project = unique(listing.projects).find((row) => row.id === owner.project)
  return {
    owner,
    workspace: workspace?.createdAt,
    project: project?.createdAt,
    checkoutId,
    checkout: checkout?.createdAt,
    directory: checkout?.path
  }
}

export async function verifiedDetails(route, get, verify) {
  const start = await verify()
  const scope = identity(start)
  const details = await workspaceDetails(get, start.owner, start.listing)
  const fresh = await verify()
  if (!isDeepStrictEqual(scope, identity(fresh)))
    throw new Error("Workspace changed while loading details")
  return {
    route,
    ok: true,
    details: { ...projectDetails(fresh.owner, fresh.listing), size: details.size }
  }
}
