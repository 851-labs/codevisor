use anyhow::{Context as _, Result};
use serde::Deserialize;

use crate::worktree::{Job, PreparedWorktree, Setup, State, Worktree, WorktreeLog};

const MAX_LINE_CHARS: usize = 8192;

#[derive(Default)]
pub(super) struct Cursor {
    latest: Option<u64>,
    since: Option<u64>,
}

pub(super) enum Event {
    Ignore,
    Ready,
    Reset,
    Log(WorktreeLog),
    Finished(Result<PreparedWorktree>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    id: u64,
    server_id: &'a str,
    kind: &'a str,
    subject_id: Option<&'a str>,
    previous_event_id: Option<u64>,
}

#[derive(Deserialize)]
struct Envelope<T> {
    payload: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    state: String,
    project_id: String,
    worktree_id: String,
    server_id: Option<String>,
    stream: Option<String>,
    line: Option<String>,
    message: Option<String>,
}

impl Cursor {
    pub(super) fn since(&self) -> Option<u64> {
        self.since
    }

    pub(super) fn decode(&mut self, data: &[u8], job: Job<'_>, server: &str) -> Event {
        let Ok(header) = serde_json::from_slice::<Header>(data) else {
            return Event::Ignore;
        };
        if header.server_id != server {
            return Event::Ignore;
        }
        if header.kind == "snapshot_required" {
            self.since = None;
            return Event::Reset;
        }
        if header.kind == "keepalive" {
            return if self.since.is_some_and(|id| id != header.id) {
                Event::Reset
            } else {
                Event::Ready
            };
        }
        if self.latest.is_some_and(|last| header.id <= last) {
            return Event::Ignore;
        }
        if let (Some(cursor), Some(previous)) = (self.since, header.previous_event_id)
            && previous != cursor
        {
            return Event::Reset;
        }
        self.since = Some(header.id);
        self.latest = self.since;

        if !header
            .subject_id
            .is_some_and(|id| id.eq_ignore_ascii_case(job.id))
        {
            return Event::Ready;
        }
        match header.kind {
            "worktree.created" => created(data, job, server),
            "worktree.setup" => progress(data, job, server),
            _ => Event::Ready,
        }
    }
}

fn created(data: &[u8], job: Job<'_>, server: &str) -> Event {
    let Ok(Envelope { payload: tree }) = serde_json::from_slice::<Envelope<Worktree>>(data) else {
        return Event::Ready;
    };
    if !tree.id.eq_ignore_ascii_case(job.id)
        || !tree.project_id.eq_ignore_ascii_case(job.project)
        || tree.server_id.as_deref() != Some(server)
    {
        return Event::Ready;
    }
    finished(job, State::Completed { worktree: tree })
}

fn progress(data: &[u8], job: Job<'_>, server: &str) -> Event {
    let Ok(Envelope { payload }) = serde_json::from_slice::<Envelope<Progress>>(data) else {
        return Event::Ready;
    };
    if !payload.worktree_id.eq_ignore_ascii_case(job.id)
        || !payload.project_id.eq_ignore_ascii_case(job.project)
        || payload.server_id.as_deref().is_some_and(|id| id != server)
    {
        return Event::Ready;
    }
    match payload.state.as_str() {
        "log" => {
            let Some(line) = payload.line else {
                return Event::Ready;
            };
            Event::Log(WorktreeLog {
                stream: payload
                    .stream
                    .map(bounded)
                    .unwrap_or_else(|| "stdout".into()),
                line: bounded(line),
            })
        }
        "failed" => finished(
            job,
            State::Failed {
                message: payload.message,
            },
        ),
        _ => Event::Ready,
    }
}

fn bounded(text: String) -> String {
    if text.len() <= MAX_LINE_CHARS {
        return text;
    }
    text.chars().take(MAX_LINE_CHARS).collect()
}

fn finished(job: Job<'_>, state: State) -> Event {
    let setup = Setup {
        worktree_id: job.id.to_owned(),
        state,
    };
    Event::Finished(
        setup
            .outcome(job.project, job.id)
            .and_then(|checkout| checkout.context("The worktree setup did not finish.")),
    )
}
