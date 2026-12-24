use super::{
    Saved,
    contract::Details,
    history::Log,
    live::{self, Change, Cursor},
};
use crate::feed::{Request, Update, backoff, next_frame};
use anyhow::{Result, ensure};
use async_channel::{Receiver, Sender};
use desktop_core::{Client, Socket};
use std::{sync::Arc, time::Duration};

struct Reader {
    client: Client,
    commands: Receiver<Request>,
    updates: Sender<Update>,
    log: Log,
}

pub(crate) async fn run(
    client: Client,
    session: String,
    id: String,
    saved: Option<Box<Saved>>,
    commands: Receiver<Request>,
    updates: Sender<Update>,
) -> Result<()> {
    let (mut owner, log) = saved.map_or_else(
        || (None, Log::default()),
        |saved| (Some(saved.thread), saved.log),
    );
    let mut reader = Reader {
        client,
        commands,
        updates,
        log,
    };
    let mut failures = 0;
    while !reader.commands.is_closed() {
        let (thread, stream) = match reader.connect(&session, &id).await {
            Ok((Some(details), stream))
                if owner
                    .as_ref()
                    .is_none_or(|previous| previous.same_thread(&details)) =>
            {
                (Arc::new(details), stream)
            }
            Err(error) if crate::cache::revocation(&error).is_none() => {
                reader.status(Some("Couldn’t open thread")).await?;
                reader.wait(None, backoff(&mut failures)).await?;
                continue;
            }
            _ => {
                reader.updates.send(Update::Thread(None)).await?;
                return Ok(());
            }
        };
        owner = Some(thread.clone());
        reader
            .updates
            .send(Update::Thread(Some(thread.clone())))
            .await?;
        if let Err(error) = reader.log.refresh(&reader.client, &thread).await {
            if crate::cache::revocation(&error).is_some() {
                reader.updates.send(Update::Thread(None)).await?;
                return Ok(());
            }
            reader.status(Some("Couldn’t load thread messages")).await?;
            reader.wait(None, backoff(&mut failures)).await?;
            continue;
        }
        reader.publish().await?;
        if let Ok(socket) = stream {
            reader.status(None).await?;
            if reader.follow(&thread, socket, &mut failures).await.is_ok() {
                continue;
            }
        }
        reader.status(Some("Reconnecting…")).await?;
        reader.wait(Some(&thread), backoff(&mut failures)).await?;
    }
    Ok(())
}

impl Reader {
    async fn connect(&self, session: &str, id: &str) -> Result<(Option<Details>, Result<Socket>)> {
        self.client.verify_connection().await?;
        let stream = self.client.socket(live::PATH).await;
        let details = Details::resolve(&self.client, session, id).await?;
        Ok((details, stream))
    }

    async fn status(&self, value: Option<&str>) -> Result<()> {
        self.updates
            .send(Update::Connection(value.map(str::to_owned)))
            .await?;
        Ok(())
    }

    async fn publish(&self) -> Result<()> {
        self.updates
            .send(Update::History(self.log.history()))
            .await?;
        Ok(())
    }

    async fn follow(
        &mut self,
        thread: &Details,
        mut socket: Socket,
        failures: &mut u32,
    ) -> Result<()> {
        let mut cursor = Cursor::default();
        loop {
            tokio::select! {
                request = self.commands.recv() => {
                    if self.command(request?, Some(thread)).await? {
                        return Ok(());
                    }
                }
                frame = next_frame(&mut socket) => {
                    let change = cursor.decode(&frame?.into_data(), thread)?;
                    *failures = 0;
                    match change {
                        Change::None => {}
                        Change::Reload => return Ok(()),
                        Change::Posted(message) => {
                            if self.log.posted(thread, *message)? {
                                self.publish().await?;
                            }
                        }
                    }
                }
            }
        }
    }

    async fn wait(&mut self, thread: Option<&Details>, delay: Duration) -> Result<()> {
        let retry = tokio::time::sleep(delay);
        tokio::pin!(retry);
        loop {
            tokio::select! {
                _ = &mut retry => return Ok(()),
                request = self.commands.recv() => {
                    if self.command(request?, thread).await? {
                        return Ok(());
                    }
                }
            }
        }
    }

    async fn command(&mut self, request: Request, thread: Option<&Details>) -> Result<bool> {
        if request == Request::Refresh {
            return Ok(true);
        }
        let error = match (&request, thread) {
            (Request::Older(cursor), Some(thread)) => match self.older(thread, cursor).await {
                Ok(()) => None,
                Err(error) if crate::cache::revocation(&error).is_some() => {
                    self.commands.close();
                    self.updates.send(Update::Thread(None)).await?;
                    return Ok(true);
                }
                Err(_) => Some("Couldn’t load earlier messages".into()),
            },
            _ => Some("Thread unavailable".into()),
        };
        self.updates.send(Update::Finished(request, error)).await?;
        Ok(false)
    }

    async fn older(&mut self, thread: &Details, cursor: &str) -> Result<()> {
        let before = cursor.parse::<u64>()?;
        ensure!(self.log.cursor() == Some(before), "Thread cursor changed");
        let page = thread.messages(&self.client, Some(before)).await?;
        self.log.merge(thread, page, Some(before))?;
        self.publish().await
    }
}
