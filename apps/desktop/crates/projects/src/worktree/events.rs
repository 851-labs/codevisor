use desktop_core::Client;
use futures_util::StreamExt as _;
use serde::Deserialize;
use tokio::sync::mpsc;

use super::{Job, Setup, Signal, State, Worktree};
use crate::LIVE_EVENTS;

const MAX_RESTARTS: usize = 3;

pub(super) async fn watch(client: &Client, job: Job<'_>, updates: mpsc::Sender<Signal>) {
    for attempt in 0..=MAX_RESTARTS {
        if let Ok(mut socket) = client.socket(LIVE_EVENTS).await {
            while let Some(Ok(frame)) = socket.next().await {
                if frame.is_close() {
                    return;
                }
                if let Some(signal) = decode(&frame.into_data(), job) {
                    if matches!(signal, Signal::Recheck) {
                        break;
                    }
                    let _ = updates.send(signal).await;
                    return;
                }
            }
        }
        if attempt < MAX_RESTARTS && updates.send(Signal::Recheck).await.is_err() {
            return;
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    kind: &'a str,
    subject_id: Option<&'a str>,
}

#[derive(Deserialize)]
struct Event<T> {
    payload: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    state: String,
    worktree_id: Option<String>,
    project_id: Option<String>,
    message: Option<String>,
}

pub(super) fn decode(data: &[u8], job: Job<'_>) -> Option<Signal> {
    let header: Header = serde_json::from_slice(data).ok()?;
    if header.kind == "snapshot_required" {
        return Some(Signal::Recheck);
    }
    if !header.subject_id?.eq_ignore_ascii_case(job.id) {
        return None;
    }
    let state = match header.kind {
        "worktree.created" => {
            let worktree = serde_json::from_slice::<Event<Worktree>>(data)
                .ok()?
                .payload;
            if !worktree.id.eq_ignore_ascii_case(job.id)
                || !worktree.project_id.eq_ignore_ascii_case(job.project)
            {
                return None;
            }
            State::Completed { worktree }
        }
        "worktree.setup" => {
            let progress = serde_json::from_slice::<Event<Progress>>(data)
                .ok()?
                .payload;
            if progress.state != "failed"
                || progress
                    .worktree_id
                    .is_some_and(|id| !id.eq_ignore_ascii_case(job.id))
                || progress
                    .project_id
                    .is_some_and(|id| !id.eq_ignore_ascii_case(job.project))
            {
                return None;
            }
            State::Failed {
                message: progress.message,
            }
        }
        _ => return None,
    };
    Some(Signal::Update(Setup {
        worktree_id: job.id.to_owned(),
        state,
    }))
}
