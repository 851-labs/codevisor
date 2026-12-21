import { Schema } from "effect"

import {
  ApplyGitSignInsRequest,
  ApplyGitSignInsResponse,
  GitAuthFlow,
  GitHostAuthStatus,
  StartGitAuthRequest
} from "./git-auth.js"
import type { Endpoint } from "./openapi-endpoints.js"
import {
  CheckProjectCloneAccessRequest,
  CreateProjectFromGitRequest,
  Project,
  ProjectCloneAccess,
  ProjectCloneProgress,
  ProjectCloneSettings,
  ProjectSetupSource,
  PublishProjectRemoteRequest,
  ReadProjectEnvFilesRequest,
  ReadProjectEnvFilesResponse,
  UpdateProjectCloneSettingsRequest
} from "./projects.js"

export const projectSetupRequestSchemas: Partial<Record<Endpoint, Schema.Constraint>> = {
  "POST /v1/projects/from-git": CreateProjectFromGitRequest,
  "PUT /v1/projects/clone-settings": UpdateProjectCloneSettingsRequest,
  "POST /v1/projects/clone-access": CheckProjectCloneAccessRequest,
  "POST /v1/git/auth/login": StartGitAuthRequest,
  "PUT /v1/git/auth/sign-ins": ApplyGitSignInsRequest,
  "POST /v1/projects/:id/env-files/read": ReadProjectEnvFilesRequest,
  "POST /v1/projects/:id/remote": PublishProjectRemoteRequest
}

const cloneResponse = Schema.Union([
  Project,
  Schema.Struct({ cloneId: Schema.String, progress: Schema.optional(ProjectCloneProgress) })
])

export const projectSetupResponseSchemas: Partial<Record<Endpoint, Schema.Constraint>> = {
  "POST /v1/projects/from-git": cloneResponse,
  "GET /v1/projects/from-git/:id": cloneResponse,
  "GET /v1/projects/clone-settings": ProjectCloneSettings,
  "PUT /v1/projects/clone-settings": ProjectCloneSettings,
  "GET /v1/projects/:id/setup-source": ProjectSetupSource,
  "POST /v1/projects/clone-access": ProjectCloneAccess,
  "GET /v1/git/auth/status": GitHostAuthStatus,
  "POST /v1/git/auth/login": GitAuthFlow,
  "GET /v1/git/auth/login/:flowId": GitAuthFlow,
  "PUT /v1/git/auth/sign-ins": ApplyGitSignInsResponse,
  "POST /v1/projects/:id/env-files/read": ReadProjectEnvFilesResponse,
  "POST /v1/projects/:id/remote": Project
}
