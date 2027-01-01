import type { Migration } from "./migration-types.js"

export const migrations123: ReadonlyArray<Migration> = [
  {
    id: 123,
    name: "keep the feed's posts, likes and deletions",
    leavesNothingBehind: true,
    sql: `
      create table if not exists feed_posts (
        id text primary key,
        root_id text not null,
        reply_to_id text,
        machine_id text not null,
        author_kind text not null check(author_kind in ('user', 'agent', 'bot')),
        author_agent_id text,
        author text not null,
        text text not null,
        media text not null,
        mentions text not null,
        created_at text not null
      );
      create index if not exists feed_posts_by_root on feed_posts(root_id, created_at);
      create index if not exists feed_posts_by_author on feed_posts(author_agent_id, created_at);
      create table if not exists feed_likes (
        post_id text not null,
        liker text not null,
        person text not null,
        liked integer not null,
        updated_at text not null,
        primary key (post_id, liker)
      );
      create table if not exists feed_deletions (
        post_id text primary key,
        deleted_at text not null
      );
    `
  }
]
