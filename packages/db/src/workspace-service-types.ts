import type {
  CreateWorkspaceRequest,
  CreateWorkspaceResponse,
  UpdateWorkspaceRequest,
  UpsertWorkspaceRequest,
  Workspace,
  WorkspaceSnapshot
} from "@codevisor/api"
import type { Effect } from "effect"

import type { DatabaseError } from "./errors.js"

export type DeleteWorkspacePane = (
  workspaceId: string,
  paneId: string
) => Effect.Effect<void, DatabaseError>

export type UpsertWorkspaceRecord = UpsertWorkspaceRequest

export type CreateWorkspaceWithSessionRecord = Omit<CreateWorkspaceRequest, "workspace"> & {
  readonly workspace: UpsertWorkspaceRecord
}

export type CreateWorkspaceWithSession = (
  request: CreateWorkspaceWithSessionRecord
) => Effect.Effect<CreateWorkspaceResponse, DatabaseError>

export interface WorkspaceRegistry {
  readonly listWorkspaceHandles: (
    projectId: string
  ) => Effect.Effect<ReadonlyArray<string>, DatabaseError>
  readonly listWorkspaces: Effect.Effect<ReadonlyArray<Workspace>, DatabaseError>
  readonly upsertWorkspace: (
    request: UpsertWorkspaceRecord
  ) => Effect.Effect<Workspace, DatabaseError>
  readonly updateWorkspace: (
    id: string,
    request: UpdateWorkspaceRequest
  ) => Effect.Effect<Workspace, DatabaseError>
  readonly deleteWorkspace: (id: string) => Effect.Effect<void, DatabaseError>
  readonly getWorkspaceSnapshot: Effect.Effect<WorkspaceSnapshot, DatabaseError>
}
