use anyhow::{Result, ensure};
use desktop_core::{Client, ServerError, segment, spawn};
use serde::{Deserialize, Serialize};
use std::{io, time::Duration};
use tokio::sync::watch;

const CALLS: &str = "/v1/voice/calls";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Offer<'a> {
    session_id: &'a str,
    sdp: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    id: String,
    session_id: String,
    sdp: String,
}

pub(super) struct Line {
    client: Client,
    answer: Answer,
}

impl Line {
    // A POST already sent must finish even after cancellation. Dropping its
    // eventual result still releases the server-side call by its own ID.
    pub async fn dial(
        client: Client,
        session: String,
        sdp: String,
        mute: watch::Receiver<bool>,
    ) -> Result<Self> {
        spawn(async move {
            let offer = Offer {
                session_id: &session,
                sdp: &sdp,
            };
            let mut delays = [500, 1000].into_iter();
            loop {
                ensure!(mute.has_changed().is_ok(), "Call cancelled");
                match client.post::<Answer>(CALLS, &offer).await {
                    Ok(answer) => {
                        let line = Self { client, answer };
                        ensure!(
                            line.answer.session_id.eq_ignore_ascii_case(&session),
                            "The call returned a different chat."
                        );
                        return Ok(line);
                    }
                    Err(error) => {
                        if let Some(server) = error.downcast_ref::<ServerError>()
                            && !server.message.is_empty()
                        {
                            anyhow::bail!("{}", server.message);
                        }
                        let Some(delay) = delays.next().filter(|_| interrupted(&error)) else {
                            return Err(error);
                        };
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                    }
                }
            }
        })
        .await?
    }

    pub fn sdp(&self) -> &str {
        &self.answer.sdp
    }
}

impl Drop for Line {
    fn drop(&mut self) {
        let client = self.client.clone();
        let path = format!("{CALLS}/{}", segment(&self.answer.id));
        spawn(async move {
            let _ = client.delete::<()>(&path).await;
        });
    }
}

fn interrupted(error: &anyhow::Error) -> bool {
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<io::Error>())
        .any(|e| {
            matches!(
                e.kind(),
                io::ErrorKind::ConnectionReset
                    | io::ErrorKind::ConnectionAborted
                    | io::ErrorKind::BrokenPipe
                    | io::ErrorKind::UnexpectedEof
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_uses_the_bot_chat_session_and_preserves_multiline_sdp() {
        let offer = Offer {
            session_id: "chat",
            sdp: "v=0\r\nm=audio 9\r\n",
        };
        assert_eq!(
            serde_json::to_value(offer).unwrap(),
            serde_json::json!({"sessionId":"chat","sdp":"v=0\r\nm=audio 9\r\n"})
        );
        let answer: Answer =
            serde_json::from_str(r#"{"id":"call","sessionId":"chat","sdp":"v=0\r\n"}"#).unwrap();
        assert_eq!(answer.id, "call");
        assert_eq!(answer.session_id, "chat");
        assert_eq!(answer.sdp, "v=0\r\n");
    }

    #[test]
    fn only_interrupted_connections_are_retried() {
        for (kind, retry) in [
            (io::ErrorKind::ConnectionReset, true),
            (io::ErrorKind::ConnectionAborted, true),
            (io::ErrorKind::TimedOut, false),
            (io::ErrorKind::PermissionDenied, false),
            (io::ErrorKind::ConnectionRefused, false),
        ] {
            let error = anyhow::Error::new(io::Error::from(kind)).context("sending offer");
            assert_eq!(interrupted(&error), retry, "{kind:?}");
        }
    }
}
