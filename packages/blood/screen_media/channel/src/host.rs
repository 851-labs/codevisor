use super::*;
use codevisor_media::OutgoingFrame;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tokio::{
    runtime::{Builder, Runtime},
    task::JoinSet,
};

type Notify = extern "C" fn(u64, u64, *const u8, usize);
static RUNTIME: OnceLock<Runtime> = OnceLock::new();
static KEY: OnceLock<[u8; 32]> = OnceLock::new();
static ACTIVE: LazyLock<Mutex<HashMap<u64, Running>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct Running {
    task: tokio::task::JoinHandle<()>,
    link: Arc<Link>,
}

struct Link {
    id: u64,
    notify: Notify,
    media: OnceLock<Arc<MediaSession>>,
    streams: [OnceLock<mpsc::Sender<Vec<u8>>>; 8],
}

impl Link {
    fn post(&self, kind: u64, payload: &[u8]) {
        (self.notify)(self.id, kind, payload.as_ptr(), payload.len())
    }

    async fn run(&self, viewer: &str) -> Result<()> {
        let endpoint = NetEndpoint::bind(NetConfig {
            secret_key: *KEY.get_or_init(generate_secret_key),
            ..config()
        })
        .await?;
        if endpoint.addr().direct_addrs.is_empty() {
            let _ = endpoint.online(Duration::from_secs(2)).await;
        }
        let addr = endpoint.addr();
        self.post(1, &serde_json::to_vec(&json!({
            "endpointId":addr.endpoint_id,"directAddrs":addr.direct_addrs,"relayUrl":addr.relay_url
        }))?);
        let peer = timeout(Duration::from_secs(20), async {
            loop {
                let peer = endpoint.accept().await?.context("closed")?;
                if peer.remote_id() == viewer {
                    return Ok::<_, anyhow::Error>(peer);
                }
                peer.close(0, "Unexpected viewer");
            }
        })
        .await??;
        let result = self.serve(&peer).await;
        peer.close(0, "Sharing ended");
        endpoint.close().await;
        result
    }

    async fn serve(&self, peer: &NetConnection) -> Result<()> {
        let media = Arc::new(MediaSession::new(
            QuicTransport::new(peer.clone()),
            MediaConfig::default(),
        ));
        self.media
            .set(media.clone())
            .ok()
            .context("already connected")?;
        let mut tasks = JoinSet::new();
        let streams = async {
            for slot in 0..8 {
                let stream = Arc::new(peer.accept_message_stream().await?);
                let (tx, mut rx) = mpsc::channel::<Vec<u8>>(32);
                self.streams[slot].set(tx).ok().context("duplicate")?;
                let writer = stream.clone();
                tasks.spawn(async move {
                    while let Some(bytes) = rx.recv().await {
                        if writer.send(MessageKind::Binary, &bytes).await.is_err() {
                            break;
                        }
                    }
                });
                let id = self.id;
                let notify = self.notify;
                (notify)(id, 10 + slot as u64, std::ptr::null(), 0);
                tasks.spawn(async move {
                    while let Ok(Some(msg)) = stream.recv().await {
                        if msg.payload.len() > 80 * 1024 {
                            break;
                        }
                        (notify)(
                            id,
                            20 + slot as u64,
                            msg.payload.as_ptr(),
                            msg.payload.len(),
                        );
                    }
                    (notify)(id, 30 + slot as u64, std::ptr::null(), 0);
                });
            }
            peer.closed().await;
            Ok::<_, anyhow::Error>(())
        };
        tokio::select! {
            done = streams => done?,
            _ = self.feedback(&media) => (),
            _ = peer.closed() => (),
        }
        media.close();
        Ok(())
    }

    async fn feedback(&self, media: &MediaSession) {
        while let Some(event) = media.next_event().await {
            let data = match event {
                Event::FrameAcked(a) => [
                    1,
                    a.stream as u64,
                    a.frame as u64,
                    a.queued.as_micros() as u64,
                    a.sending.as_micros() as u64,
                    a.acked_after.as_micros() as u64,
                ],
                Event::FrameLost { stream, frame } => [2, stream as u64, frame as u64, 0, 0, 0],
                Event::LtrAcked { stream, token } => [3, stream as u64, token, 0, 0, 0],
                Event::RefreshRequested { stream, keyframe } => {
                    [4, stream as u64, keyframe as u64, 0, 0, 0]
                }
                _ => continue,
            };
            (self.notify)(self.id, 2, data.as_ptr().cast(), 48);
        }
    }

    fn call(&self, op: u64, input: &[u8], extra: &[u8]) -> Result<u64> {
        if (10..18).contains(&op) {
            self.streams[op as usize - 10]
                .get()
                .context("closed")?
                .try_send(input.to_vec())?;
            return Ok(1);
        }
        let media = self.media.get().context("offline")?;
        match op {
            2 => {
                ensure!(input.len() >= 12);
                let frame = media.send_frame(OutgoingFrame {
                    stream: input[0],
                    keyframe: input[1] != 0,
                    refresh: input[2] != 0,
                    ltr_token: (input[3] != 0)
                        .then(|| u64::from_be_bytes(input[4..12].try_into().unwrap())),
                    meta: &input[12..],
                    data: extra,
                })?;
                Ok(frame as u64 + 1)
            }
            4 | 5 => Ok(media.send_datagram(
                if op == 4 {
                    DatagramKind::Cursor
                } else {
                    DatagramKind::Audio
                },
                input,
            ) as u64),
            _ => anyhow::bail!("unknown host operation"),
        }
    }
}

// Swift keeps the callback for the lifetime of the library. IDs, never Swift
// pointers, cross the asynchronous boundary. Frame bytes live for one call.
#[unsafe(no_mangle)]
unsafe extern "C" fn cv_screen_host_v1(
    id: u64,
    op: u64,
    data: *const u8,
    len: usize,
    extra: *const u8,
    size: usize,
    out: *mut u64,
    notify: Notify,
) -> u64 {
    std::panic::catch_unwind(|| -> Result<u64> {
        if op == 0 {
            let key = codevisor_net::endpoint_id_for(KEY.get_or_init(generate_secret_key));
            notify(id, 0, key.as_ptr(), key.len());
            return Ok(1);
        }
        let input = if len == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(data, len) }
        };
        let mut active = ACTIVE.lock().unwrap();
        if op == 1 {
            ensure!(!active.contains_key(&id));
            let viewer = std::str::from_utf8(input)?.to_owned();
            let rt = RUNTIME.get_or_init(|| {
                Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .unwrap()
            });
            let link = Arc::new(Link {
                id,
                notify,
                media: OnceLock::new(),
                streams: Default::default(),
            });
            let worker = link.clone();
            let task = rt.spawn(async move {
                let _ = worker.run(&viewer).await;
                worker.post(3, &[]);
            });
            active.insert(id, Running { task, link });
            return Ok(1);
        }
        let running = active.get(&id).context("stale session")?;
        if op == 99 {
            running.task.abort();
            if let Some(media) = running.link.media.get() {
                media.close()
            }
            active.remove(&id);
            return Ok(1);
        }
        let link = running.link.clone();
        drop(active);
        if op == 3 {
            let media = link.media.get().context("offline")?;
            let a = media.admission();
            let s = media.stats();
            let values = [
                a.admit as u64,
                a.backlog_bytes as u64,
                (a.estimate_bps / 1000.) as u64,
                (a.encoder_ceiling_bps / 1000.) as u64,
                a.sampled as u64,
                s.rtt.as_micros() as u64,
                s.loss_rate.to_bits(),
            ];
            unsafe { std::ptr::copy_nonoverlapping(values.as_ptr(), out, values.len()) };
            return Ok(1);
        }
        let frame = if size == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(extra, size) }
        };
        link.call(op, input, frame)
    })
    .ok()
    .and_then(Result::ok)
    .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    type Notice = (u64, Vec<u8>);
    static EVENTS: OnceLock<mpsc::UnboundedSender<Notice>> = OnceLock::new();

    extern "C" fn receive(_: u64, kind: u64, bytes: *const u8, n: usize) {
        let body = if n == 0 {
            vec![]
        } else {
            unsafe { std::slice::from_raw_parts(bytes, n) }.to_vec()
        };
        let _ = EVENTS.get().unwrap().send((kind, body));
    }

    fn send(id: u64, op: u64, data: &[u8], tile: &[u8]) -> u64 {
        unsafe {
            cv_screen_host_v1(
                id,
                op,
                data.as_ptr(),
                data.len(),
                tile.as_ptr(),
                tile.len(),
                std::ptr::null_mut(),
                receive,
            )
        }
    }

    #[tokio::test]
    async fn viewer_receives_host_tile_after_hello() -> Result<()> {
        let (tx, mut rx) = mpsc::unbounded_channel();
        EVENTS.set(tx).unwrap();
        let result = timeout(Duration::from_secs(15), async {
            let viewer = NetEndpoint::bind(config()).await?;
            ensure!(send(7, 0, &[], &[]) == 1);
            let (_, key) = rx.recv().await.context("host key")?;
            let host = String::from_utf8(key)?;
            ensure!(send(7, 1, viewer.endpoint_id().as_bytes(), &[]) == 1);
            let (kind, data) = rx.recv().await.context("address")?;
            ensure!(kind == 1);
            let mut grant: Value = serde_json::from_slice(&data)?;
            grant["token"] = json!("test");
            let hello = async {
                ensure!(rx.recv().await == Some((10, vec![])));
                ensure!(rx.recv().await == Some((20, b"\x01test".to_vec())));
                ensure!(send(7, 10, &[1], &[]) == 1);
                Ok::<_, anyhow::Error>(())
            };
            let (_, mut watching) = tokio::try_join!(hello, connect(&viewer, &host, &grant))?;
            let header = [0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 42];
            ensure!(send(8, 99, &[], &[]) == 0);
            ensure!(send(7, 2, &header, &[123; 2048]) != 0);
            let packet = watching.inbox.as_mut().context("inbox")?.recv().await.context("picture")?;
            ensure!(packet[..5] == [9, 0, 1, 1, 1]);
            ensure!(packet[14] == 42 && packet[15..] == [123; 2048]);
            Ok::<_, anyhow::Error>(())
        })
        .await;
        ensure!(send(7, 99, &[], &[]) == 1);
        ensure!(send(7, 10, &[1], &[]) == 0);
        result?
    }
}
