use crate::channel::{self, Channel};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::net::TcpStream;
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message, protocol::Role},
};

const MAX_MESSAGE: usize = 64 * 1024 * 1024;

#[derive(Deserialize)]
struct Piece {
    kind: String,
    data: String,
}

pub async fn forward(stream: TcpStream, buffer: Vec<u8>, mut channel: Channel) -> Result<()> {
    let socket = WebSocketStream::from_partially_read(stream, buffer, Role::Server, None).await;
    let (mut sink, mut source) = socket.split();
    let upload = async {
        while let Some(message) = source.next().await {
            match message? {
                Message::Text(s) => {
                    channel
                        .tx
                        .send(&json!({"kind":"text","data":s.as_str()}))
                        .await?
                }
                Message::Binary(b) => {
                    channel
                        .tx
                        .send(&json!({"kind":"binary","data":B64.encode(b)}))
                        .await?
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        Ok(())
    };
    let download = async {
        let mut parts = Vec::new();
        loop {
            let piece = channel::receive(&channel.tx, &mut channel.rx).await?;
            if let Some(message) = assemble(&mut parts, piece)? {
                sink.send(message).await?;
            }
        }
    };
    tokio::select! {r=upload=>r,r=download=>r}
}

fn assemble(parts: &mut Vec<u8>, piece: Piece) -> Result<Option<Message>> {
    let msg = match piece.kind.as_str() {
        "text" if parts.is_empty() => Message::text(piece.data),
        "binary" if parts.is_empty() => Message::binary(B64.decode(piece.data)?),
        kind @ ("part" | "text-end" | "binary-end") => {
            let data = B64.decode(piece.data)?;
            ensure!(
                parts.len() + data.len() <= MAX_MESSAGE,
                "Oversized WebSocket message"
            );
            parts.extend(data);
            if kind == "part" {
                return Ok(None);
            }
            let bytes = std::mem::take(parts);
            if kind == "text-end" {
                Message::text(String::from_utf8(bytes)?)
            } else {
                Message::binary(bytes)
            }
        }
        _ => bail!("Invalid machine WebSocket message"),
    };
    Ok(Some(msg))
}
