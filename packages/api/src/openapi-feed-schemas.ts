import type { Schema } from "effect"

import {
  CreatedFeedPost,
  CreateFeedPostRequest,
  FeedPage,
  FeedPeople,
  FeedPost,
  FeedThread,
  LikeFeedPostRequest
} from "./feed.js"
import type { Endpoint } from "./openapi-endpoints.js"

export const feedRequestSchemas: Partial<Record<Endpoint, Schema.Constraint>> = {
  "POST /v1/feed/posts": CreateFeedPostRequest,
  "PUT /v1/feed/posts/:id/like": LikeFeedPostRequest
}

export const feedResponseSchemas: Partial<Record<Endpoint, Schema.Constraint>> = {
  "GET /v1/feed": FeedPage,
  "GET /v1/feed/people": FeedPeople,
  "POST /v1/feed/posts": CreatedFeedPost,
  "GET /v1/feed/posts/:id": FeedThread,
  "PUT /v1/feed/posts/:id/like": FeedPost
}
