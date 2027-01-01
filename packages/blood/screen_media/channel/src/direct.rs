//! Dial a pinned endpoint without a relay. The returned socket carries the same
//! frames as the accepting end in the Blood server. Closing it cancels the task.
use anyhow::{Context, Result, ensure};
use codevisor_net::{ALPN_CHANNELS, NetAddr, NetConfig, NetEndpoint, PathPolicy, local_channel};
use serde_json::Value;
use std::{
    net::SocketAddr, os::fd::IntoRawFd, os::unix::net::UnixStream, sync::LazyLock, time::Duration,
};
use tokio::{net::UnixStream as Socket, runtime::Runtime, time::timeout};

static RUNTIME: LazyLock<Option<Runtime>> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .ok()
});

fn config(key: [u8; 32]) -> NetConfig {
    NetConfig {
        secret_key: key,
        relays: vec![],
        trust_anchors_pem: vec![],
        bind_addrs: vec![],
        path_policy: PathPolicy::DirectOnly,
        alpns: vec![ALPN_CHANNELS.to_vec()],
    }
}

fn destination(input: &[u8]) -> Result<NetAddr> {
    let v: Value = serde_json::from_slice(input)?;
    let endpoint_id = super::field(&v, "endpointId")?.to_owned();
    let addresses: Vec<SocketAddr> = serde_json::from_value(v["directAddrs"].clone())?;
    let direct_addrs: Vec<_> = addresses
        .into_iter()
        .filter(|a| {
            a.port() != 0
                && match a.ip() {
                    std::net::IpAddr::V4(ip) => ip.is_private() || ip.is_link_local(),
                    std::net::IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local(),
                }
        })
        .take(16)
        .map(|a| a.to_string())
        .collect();
    ensure!(!direct_addrs.is_empty());
    Ok(NetAddr {
        endpoint_id,
        relay_url: None,
        direct_addrs,
    })
}

pub fn open(input: &[u8]) -> Result<u64> {
    let (seed, address) = input
        .split_first_chunk::<32>()
        .context("missing identity")?;
    let address = destination(address)?;
    let rt = RUNTIME.as_ref().context("no runtime")?;
    let (ours, theirs) = UnixStream::pair()?;
    ours.set_nonblocking(true)?;
    let plan = config(*seed);
    rt.spawn(async move {
        let Ok(socket) = Socket::from_std(ours) else {
            return;
        };
        let _ = serve(plan, address, socket).await;
    });
    // Reserve zero for failure.
    Ok(theirs.into_raw_fd() as u64 + 1)
}

async fn serve(plan: NetConfig, address: NetAddr, socket: Socket) -> Result<()> {
    let endpoint = NetEndpoint::bind(plan).await?;
    let connect = async {
        let connection = endpoint.connect(&address, ALPN_CHANNELS).await?;
        let stream = connection.open_message_stream().await?;
        anyhow::Ok((connection, stream))
    };
    let (connection, stream) = timeout(Duration::from_secs(4), connect).await??;
    local_channel::carry(connection, stream, socket).await;
    endpoint.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use codevisor_net::{MessageKind, generate_secret_key};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn exchange_with_a_local_server() -> Result<()> {
        let server = NetEndpoint::bind(config(generate_secret_key())).await?;
        let address = server.addr();
        let (mut local, peer) = Socket::pair()?;
        let task = tokio::spawn(serve(config(generate_secret_key()), address, peer));
        timeout(Duration::from_secs(8), async {
            local.write_all(b"\x00\x00\x00\x00\x02hi").await?;
            let conn = server.accept().await?.context("server stopped")?;
            let stream = conn.accept_message_stream().await?;
            assert_eq!(stream.recv().await?.context("closed")?.payload, b"hi");
            stream.send(MessageKind::Binary, b"ok").await?;
            let mut reply = [0; 7];
            local.read_exact(&mut reply).await?;
            assert_eq!(&reply, b"\x01\x00\x00\x00\x02ok");
            drop(local);
            task.await??;
            anyhow::Ok(())
        })
        .await??;
        server.close().await;
        Ok(())
    }
}
