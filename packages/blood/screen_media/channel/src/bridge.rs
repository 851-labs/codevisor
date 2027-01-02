use super::*;
use network::runtime;

enum State {
    Ready,
    Offered(String),
    Watching(Session),
}

struct Bridge {
    state: State,
    network: Arc<Network>,
}

impl Bridge {
    fn new() -> Result<Self> {
        Ok(Self {
            network: runtime().block_on(network::current())?,
            state: State::Ready,
        })
    }
    fn call(&mut self, operation: u64, bytes: &[u8]) -> Result<Vec<u8>> {
        match operation {
            1 => Ok(serde_json::to_vec(&app(&self.network))?),
            2 => {
                let args = serde_json::from_slice(bytes)?;
                if self.network.endpoint.endpoint_id().eq_ignore_ascii_case(field(&args, "hostKey")?) {
                    self.network = runtime().block_on(network::mirror())?;
                }
                let here = runtime().block_on(self.network.address());
                let body = start(&self.network, &here, &args)?;
                self.state = State::Offered(field(&args, "hostKey")?.into());
                Ok(serde_json::to_vec(&body)?)
            }
            3 => {
                let State::Offered(host) = &self.state else {
                    anyhow::bail!("no offer")
                };
                let grant = serde_json::from_slice(bytes)?;
                let watched = runtime().block_on(async {
                    timeout(
                        Duration::from_secs(15),
                        connect(&self.network, host, &grant),
                    )
                    .await
                })??;
                self.state = State::Watching(watched);
                Ok(vec![])
            }
            _ => {
                let State::Watching(session) = &mut self.state else {
                    anyhow::bail!("not open")
                };
                match operation {
                    5 if bytes.len() == 9 && bytes[0] < 8 => {
                        session
                            .media
                            .ack_ltr(bytes[0], u64::from_be_bytes(bytes[1..].try_into()?));
                        Ok(vec![])
                    }
                    6 if bytes.len() == 1 && bytes[0] < 8 => {
                        session.media.request_refresh(bytes[0], true);
                        Ok(vec![])
                    }
                    7 if bytes.len() == 1 => {
                        session.audio.volume(bytes[0]);
                        Ok(vec![])
                    }
                    8 => {
                        let stats = session.media.stats();
                        let path = session.connection.paths().into_iter().find(|p| p.selected);
                        Ok(serde_json::to_vec(&serde_json::json!({
                            "rtt_us": path.as_ref().map(|p| (p.rtt_ms * 1000.).round() as u64),
                            "relay": path.map(|p| p.is_relay),
                            "bytes": stats.bytes_received,
                            "skipped": stats.frames_skipped,
                            "recovered": stats.fec_recoveries,
                        }))?)
                    }
                    11..=18 => {
                        runtime().block_on(async {
                            timeout(
                                Duration::from_secs(1),
                                session.send((operation - 10) as u8, bytes),
                            )
                            .await
                        })??;
                        Ok(vec![])
                    }
                    _ => anyhow::bail!("unknown operation"),
                }
            }
        }
    }
}

enum Channel {
    Screen(Box<Bridge>),
    /// Everything that comes in for one viewer. Its owner waits here while another thread sends.
    Feed(mpsc::Receiver<Vec<u8>>),
    Voice(Box<voice::Peer>),
}
struct Worker {
    channel: Channel,
    reply: Vec<u8>,
}

impl Worker {
    fn handle(channel: Channel) -> u64 {
        Box::into_raw(Box::new(Worker { channel, reply: vec![] })) as u64
    }

    /// The feed ends by itself when the viewer closes: its senders go away with the session.
    fn feed(&mut self) -> Option<u64> {
        let Channel::Screen(screen) = &mut self.channel else { return None };
        let State::Watching(session) = &mut screen.state else { return None };
        session.inbox.take().map(|inbox| Worker::handle(Channel::Feed(inbox)))
    }

    fn call(&mut self, operation: u64, input: &[u8]) -> Result<Vec<u8>> {
        match &mut self.channel {
            Channel::Screen(screen) => screen.call(operation, input),
            Channel::Feed(inbox) => {
                anyhow::ensure!(operation == 4, "a feed only receives");
                Ok(inbox.blocking_recv().unwrap_or_else(|| vec![0]))
            }
            Channel::Voice(peer) => peer.call(operation, input),
        }
    }
}

// One caller per worker. No borrowed data survives the call. A reply is
// consumed by a separate copy call so the worker allocates exactly once.
#[unsafe(no_mangle)]
unsafe extern "C" fn cv_media_v1(
    handle: u64,
    op: u64,
    data: *const u8,
    n: usize,
    out: *mut u8,
    len: usize,
) -> u64 {
    std::panic::catch_unwind(|| {
        #[cfg(unix)]
        if op == 200 && !data.is_null() && n >= 32 {
            return direct::open(unsafe { std::slice::from_raw_parts(data, n) }).unwrap_or(0);
        }
        if op == 210 || op == 211 {
            let said = if n == 0 || data.is_null() {
                &[][..]
            } else {
                unsafe { std::slice::from_raw_parts(data, n) }
            };
            if op == 211 {
                network::changed();
                return 1;
            }
            return network::identify(said).is_ok() as u64;
        }
        if op == 0 || op == 100 {
            let channel = if op == 0 {
                Bridge::new().map(|s| Channel::Screen(Box::new(s)))
            } else {
                voice::Peer::open().map(|s| Channel::Voice(Box::new(s)))
            };
            return channel.map_or(0, Worker::handle);
        }
        if handle == 0 {
            return 0;
        }
        if op == 99 {
            // What it drops belongs to the runtime.
            let _inside = runtime().enter();
            drop(unsafe { Box::from_raw(handle as *mut Worker) });
            return 1;
        }
        let b = unsafe { &mut *(handle as *mut Worker) };
        if op == 9 {
            return b.feed().unwrap_or(0);
        }
        if op == 98 {
            if len != b.reply.len() || len == 0 || out.is_null() {
                return 0;
            }
            unsafe { std::ptr::copy_nonoverlapping(b.reply.as_ptr(), out, len) };
            b.reply.clear();
            return 1;
        }
        let input = if n == 0 {
            &[][..]
        } else {
            if data.is_null() {
                return 0;
            }
            unsafe { std::slice::from_raw_parts(data, n) }
        };
        match b.call(op, input) {
            Ok(reply) => {
                b.reply = reply;
                b.reply.len() as u64 + 1
            }
            Err(_) => 0,
        }
    })
    .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_can_look_at_what_it_shares_itself() -> Result<()> {
        let host = runtime().block_on(network::current())?;
        let own = host.endpoint.endpoint_id();
        let mut viewer = Bridge::new()?;
        let offer = viewer.call(2, &serde_json::to_vec(&serde_json::json!({
            "hostKey": own, "nonce": "a".repeat(64),
            "viewerId": "12345678-1234-1234-1234-123456789abc", "displayId": ""
        }))?)?;
        let offer: Value = serde_json::from_slice(&offer)?;
        let key = field(&offer["app"], "key")?;
        ensure!(key != own && offer["media"]["endpointId"] == key);

        let visitor = network::expect(key, "scratch");
        let shares = runtime().spawn(async move {
            let network::Visitor { connection, control, .. } = visitor.await?;
            control.send(MessageKind::Binary, &[1]).await?;
            for _ in 2..=8 {
                connection.accept_message_stream().await?.recv().await?;
            }
            connection.closed().await;
            Ok::<_, anyhow::Error>(())
        });
        let addr = runtime().block_on(host.address());
        let grant = serde_json::json!({
            "endpointId": addr.endpoint_id, "directAddrs": addr.direct_addrs, "token": "scratch"
        });
        viewer.call(3, &serde_json::to_vec(&grant)?)?;
        ensure!(matches!(viewer.state, State::Watching(_)));
        drop(shares);
        Ok(())
    }
}
