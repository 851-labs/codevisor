use crate::{
    Client, Socket,
    navigation::{Machine, Navigation},
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::StreamExt;
use serde::Deserialize;
use std::{collections::HashSet, time::Duration};
use tokio::{
    sync::mpsc,
    time::{sleep, timeout},
};

#[derive(Debug)]
pub enum Update {
    Snapshot(Machine, Box<Navigation>),
    Delta(Box<Delta>),
    Catalog,
    Bots,
    Settings,
    Offline(String),
}

#[derive(Debug, Deserialize)]
pub struct Delta {
    #[serde(flatten)]
    changes: Navigation,
    deleted: Vec<Deletion>,
}

#[derive(Debug, Deserialize)]
struct Deletion {
    table: Table,
    id: String,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Table {
    Projects,
    Sessions,
    Workspaces,
    WorkspacePanes,
    Checkouts,
}

impl Navigation {
    pub fn apply(&mut self, delta: Delta) {
        let Delta { changes, deleted } = delta;
        if changes.event_cursor <= self.event_cursor {
            return;
        }
        self.event_cursor = changes.event_cursor;
        merge(
            &mut self.projects,
            changes.projects,
            &deleted,
            Table::Projects,
            |p| &p.id,
        );
        merge(
            &mut self.workspaces,
            changes.workspaces,
            &deleted,
            Table::Workspaces,
            |w| &w.id,
        );
        merge(
            &mut self.panes,
            changes.panes,
            &deleted,
            Table::WorkspacePanes,
            |p| &p.id,
        );
        merge(
            &mut self.sessions,
            changes.sessions,
            &deleted,
            Table::Sessions,
            |s| &s.id,
        );
        merge(
            &mut self.checkouts,
            changes.checkouts,
            &deleted,
            Table::Checkouts,
            |c| &c.id,
        );
        self.normalize();
    }
}

fn merge<T>(
    rows: &mut Vec<T>,
    changes: Vec<T>,
    deleted: &[Deletion],
    table: Table,
    id: impl Fn(&T) -> &str,
) {
    let mut replaced: HashSet<&str> = deleted
        .iter()
        .filter(|item| item.table == table)
        .map(|item| item.id.as_str())
        .collect();
    replaced.extend(changes.iter().map(&id));
    if !replaced.is_empty() {
        rows.retain(|row| !replaced.contains(id(row)));
        rows.extend(changes);
    }
}

pub struct Feed {
    pub updates: mpsc::Receiver<Update>,
    pub reload: mpsc::Sender<()>,
}

pub fn subscribe(client: Client) -> Feed {
    let (tx, updates) = mpsc::channel(32);
    let (reload, mut reloads) = mpsc::channel(1);
    crate::spawn(async move {
        loop {
            tokio::select! {
                _ = tx.closed() => break,
                command = reloads.recv() => if command.is_none() { break; },
                result = follow(&client, &tx) => {
                    if let Err(error) = result {
                        if tx.send(Update::Offline(format!("{error:#}"))).await.is_err() { break; }
                        tokio::select! {
                            _ = tx.closed() => break,
                            _ = sleep(Duration::from_secs(3)) => (),
                            _ = reloads.recv() => (),
                        }
                    }
                }
            }
        }
    });
    Feed { updates, reload }
}

async fn follow(client: &Client, tx: &mpsc::Sender<Update>) -> Result<()> {
    let (machine, mut snapshot): (Machine, Navigation) =
        tokio::try_join!(client.get("/v1/info"), client.get("/v1/navigation"))?;
    snapshot.normalize();
    let mut cursor = snapshot.event_cursor;
    tx.send(Update::Snapshot(machine, Box::new(snapshot)))
        .await?;
    let mut socket = client
        .socket(&format!("/v1/events/socket?since={cursor}&sync=1"))
        .await?;
    loop {
        let bytes = timeout(Duration::from_secs(60), next_frame(&mut socket)).await??;
        if let Some(update) = decode(&mut cursor, &bytes)? {
            tx.send(update).await?;
        }
    }
}

async fn next_frame(socket: &mut Socket) -> Result<Vec<u8>> {
    use tokio_tungstenite::tungstenite::Message;
    while let Some(message) = socket.next().await {
        match message? {
            Message::Text(text) => return Ok(text.as_bytes().to_vec()),
            Message::Binary(data) => return Ok(data.into()),
            Message::Close(_) => break,
            _ => {}
        }
    }
    bail!("The server closed the connection")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Envelope<'a> {
    id: u64,
    kind: &'a str,
    previous_event_id: Option<u64>,
}

fn decode(cursor: &mut u64, bytes: &[u8]) -> Result<Option<Update>> {
    let event: Envelope = serde_json::from_slice(bytes)?;
    if event.kind == "snapshot_required" {
        bail!("The server requested a fresh snapshot");
    }
    if event.kind == "keepalive" {
        ensure!(event.id == *cursor, "Missed updates");
        return Ok(None);
    }
    if event.id <= *cursor {
        return Ok(None);
    }
    ensure!(
        event.previous_event_id.is_none_or(|prior| prior == *cursor),
        "Missed updates"
    );
    let update = match event.kind {
        "navigation.changed" => {
            #[derive(Deserialize)]
            struct Payload {
                payload: Delta,
            }
            let frame: Payload =
                serde_json::from_slice(bytes).context("Refreshing workspace list")?;
            ensure!(
                event.id == frame.payload.changes.event_cursor,
                "Invalid navigation cursor"
            );
            Some(Update::Delta(Box::new(frame.payload)))
        }
        "bot.updated" | "bot.message" => Some(Update::Bots),
        "harness.auth.updated" | "harness.lifecycle.updated" => Some(Update::Catalog),
        "sync.changed" => Some(Update::Settings),
        _ => None,
    };
    *cursor = event.id;
    Ok(update)
}

impl Delta {
    pub fn sessions(&self) -> &[crate::navigation::Session] {
        &self.changes.sessions
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_navigation_stream_in_order_and_reject_gaps_before_mutating() {
        let mut cursor = 6;
        let mut snapshot: Navigation = serde_json::from_str(
            r#"{
            "eventCursor":6,"projects":[],"workspaces":[],"sessions":[],"panes":[],
            "checkouts":[{"id":"a","path":"/a"},{"id":"b","path":"/b"}]
        }"#,
        )
        .unwrap();
        let update = br#"{"kind":"navigation.changed","id":10,"previousEventId":7,"payload":{
            "eventCursor":10,"projects":[],"workspaces":[],"sessions":[],"panes":[],
            "deleted":[{"table":"checkouts","id":"a"}],"checkouts":[{"id":"b","path":"/new"}]
        }}"#;
        assert!(decode(&mut cursor, update).is_err());
        assert_eq!(cursor, 6);
        assert!(
            decode(&mut cursor, br#"{"kind":"update.changed","id":7}"#)
                .unwrap()
                .is_none()
        );
        let Some(Update::Delta(delta)) = decode(&mut cursor, update).unwrap() else {
            panic!()
        };
        snapshot.apply(*delta);
        assert_eq!(snapshot.checkouts.len(), 1);
        assert_eq!(snapshot.checkouts[0].path, "/new");
        assert_eq!(cursor, 10);
        assert!(decode(&mut cursor, update).unwrap().is_none());
        assert!(decode(&mut cursor, br#"{"kind":"keepalive","id":12}"#).is_err());
    }
}
