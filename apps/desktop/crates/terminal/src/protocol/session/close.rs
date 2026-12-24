use super::{Changed, Created, Frame, Session, Size};
use anyhow::Result;
use desktop_core::Client;
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

const PROBE_SIZE: Size = Size { cols: 80, rows: 24 };
const STOP_TIMEOUT: Duration = Duration::from_secs(22);

pub struct ShellTarget(pub(crate) Session);

impl ShellTarget {
    pub async fn lookup(client: Client, key: String) -> Result<Option<Self>> {
        let session = Session::new(client, key, String::new());
        session.validate()?;
        session.client.verify_connection().await?;
        let Some(current) = session.request(PROBE_SIZE, true).await? else {
            return Ok(None);
        };
        Ok(Some(Self(session.fresh(Some(current)))))
    }

    pub async fn close(self) -> Result<()> {
        self.0.stop(false).await
    }
}

impl Session {
    pub async fn stop(&self, restart: bool) -> Result<()> {
        if !self.owned() {
            return Ok(());
        }
        let binding = self.binding.lock().await;
        let Some(target) = binding.as_ref() else {
            return Ok(());
        };
        timeout(STOP_TIMEOUT, self.stop_target(target, restart))
            .await
            .map_err(|_| anyhow::anyhow!("Timed out verifying terminal shutdown."))?
    }

    async fn stop_target(&self, target: &Created, restart: bool) -> Result<()> {
        target.validate()?;
        self.client.verify_connection().await?;
        let Some(current) = self.registered(target, restart).await? else {
            return Ok(());
        };
        let result = timeout(Duration::from_secs(14), current.signal_close(&self.client)).await;
        for attempt in 0..4 {
            if attempt > 0 {
                sleep(Duration::from_millis(120)).await;
            }
            if self.registered(target, restart).await?.is_none() {
                return Ok(());
            }
        }
        result??;
        anyhow::bail!("The terminal is still running.")
    }

    async fn registered(&self, target: &Created, restart: bool) -> Result<Option<Created>> {
        let mut delay = Duration::from_millis(100);
        loop {
            match self.request(PROBE_SIZE, true).await {
                Ok(current) => return target.match_for_close(current, restart),
                Err(error)
                    if error
                        .downcast_ref::<desktop_core::ServerError>()
                        .is_some_and(|e| e.message == "Terminal is stopping") =>
                {
                    sleep(delay).await;
                    delay = (delay * 2).min(Duration::from_secs(1));
                }
                Err(error) => return Err(error),
            }
        }
    }
}

impl Created {
    fn match_for_close(&self, current: Option<Created>, restart: bool) -> Result<Option<Created>> {
        match current {
            Some(shell) if shell.terminal_id == self.terminal_id => Ok(Some(shell)),
            Some(other) if restart => Err(Changed(Some(other)).into()),
            _ => Ok(None),
        }
    }

    async fn signal_close(&self, client: &Client) -> Result<()> {
        let mut socket = self
            .socket(client, self.next_output_seq.saturating_sub(1))
            .await?;
        let request = json!({"type":"close","clientId":Uuid::new_v4(),"clientSeq":1});
        socket.send(Message::text(request.to_string())).await?;
        while let Some(frame) = socket.next().await {
            match Frame::decode(frame?) {
                Some(Frame::Ack { client_seq: 1 } | Frame::Exit { .. }) => return Ok(()),
                Some(Frame::Error { .. }) => {
                    anyhow::bail!("The server could not close this terminal.")
                }
                _ => {}
            }
        }
        anyhow::bail!("Lost the terminal connection during shutdown.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reused_key_never_grants_permission_to_stop_its_replacement() {
        let old = Created::for_id("a".into());
        let new = Created::for_id("b".into());
        for restart in [false, true] {
            assert!(old.match_for_close(None, restart).unwrap().is_none());
            assert_eq!(
                old.match_for_close(Some(old.clone()), restart)
                    .unwrap()
                    .unwrap()
                    .terminal_id,
                "a"
            );
        }
        assert!(
            old.match_for_close(Some(new.clone()), false)
                .unwrap()
                .is_none()
        );
        let changed = old
            .match_for_close(Some(new), true)
            .unwrap_err()
            .downcast::<Changed>()
            .unwrap();
        assert_eq!(changed.0.unwrap().terminal_id, "b");
    }
}
