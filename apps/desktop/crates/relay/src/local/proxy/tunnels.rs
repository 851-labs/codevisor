use super::*;

const READY: &[u8] = b"HTTP/1.1 200 Connection Established\r\n\r\n";

async fn head(socket: &mut TcpStream) -> Result<String> {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        assert!(bytes.len() < 16384);
        bytes.push(socket.read_u8().await?);
    }
    Ok(String::from_utf8(bytes)?)
}

async fn read(socket: &mut TcpStream, expected: &[u8]) -> Result<()> {
    let mut received = vec![0; expected.len()];
    socket.read_exact(&mut received).await?;
    assert_eq!(received, expected);
    Ok(())
}

impl Exchange<'_> {
    async fn credit(&self, seq: u64, plaintext: usize) -> Result<()> {
        let (frame, data) = frames(self.stream).await?.remove(0);
        assert_eq!(
            frame,
            json!({"t":"credit","seq":seq,"channelId":self.id,"bytes":plaintext+16})
        );
        assert!(data.is_empty());
        Ok(())
    }

    async fn closed(&self, seq: u64) -> Result<()> {
        let (frame, data) = frames(self.stream).await?.remove(0);
        assert_eq!(
            frame,
            json!({"t":"close","seq":seq,"channelId":self.id,"reason":"done"})
        );
        assert!(data.is_empty());
        Ok(())
    }

    async fn connect_head(&self, auth: &str) -> Result<()> {
        let request = String::from_utf8(self.raw(2).await?)?;
        assert!(request.starts_with("CONNECT example.test:443 HTTP/1.1\r\n"));
        assert!(request.contains("\r\nhost: example.test:443\r\n"));
        assert!(request.contains(&format!("\r\nproxy-authorization: {auth}\r\n")));
        assert!(request.ends_with("\r\n\r\n"));
        Ok(())
    }
}

async fn established<'a>(
    bridge: &Bridge,
    stream: &'a MessageStream,
    auth: &str,
) -> Result<(TcpStream, Exchange<'a>)> {
    let mut socket = open(bridge, &connect(auth)).await?;
    let (tunnel, _) = Exchange::accept(stream, "byte-stream").await?;
    tunnel.connect_head(auth).await?;
    tunnel.send_bytes(1, READY).await?;
    assert!(head(&mut socket).await?.starts_with("HTTP/1.1 200 "));
    tunnel.credit(3, READY.len()).await?;
    Ok((socket, tunnel))
}

#[tokio::test]
async fn connect_waits_for_credit_and_preserves_read_ahead_and_client_half_close() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let mut socket = open(bridge, &(connect(&auth) + "early")).await?;
        let (tunnel, params) = Exchange::open(stream, "byte-stream").await?;
        assert_eq!(params, json!({"service":"codevisor-loopback","version":1}));

        // While this stream has no credit, the next frame must be the HTTP open.
        issue(bridge, stream, PASSWORD).await?;
        tunnel.grant(0, connect(&auth).len() + 16).await?;
        tunnel.connect_head(&auth).await?;
        let accepted = [READY, &[255, 0, 2]].concat();
        tunnel.send_bytes(1, &accepted).await?;
        let status = head(&mut socket).await?;
        assert!(status.starts_with("HTTP/1.1 200 Connection Established\r\n"));
        assert!(!status.contains("content-length") && !status.contains("connection: close"));
        read(&mut socket, &[255, 0, 2]).await?;

        tunnel.credit(3, accepted.len()).await?;
        tunnel.grant(2, 5 + 16).await?;
        assert_eq!(tunnel.raw(4).await?, b"early");
        tunnel.grant(3, 16).await?;
        socket.shutdown().await?;
        assert!(tunnel.raw(5).await?.is_empty());

        tunnel.send_bytes(4, b"trailing").await?;
        tunnel.send_bytes(5, &[]).await?;
        let mut tail = vec![];
        socket.read_to_end(&mut tail).await?;
        assert_eq!(tail, b"trailing");
        tunnel.credit(6, tail.len()).await?;
        tunnel.credit(7, 0).await?;
        tunnel.closed(8).await
    })
    .await
}

#[tokio::test]
async fn upload_larger_than_the_credit_window_arrives_intact_before_fin() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let (mut socket, tunnel) = established(bridge, stream, &auth).await?;
        let body: Vec<_> = (0..=250u8).cycle().take(1024 * 1024 + 1).collect();
        let client = async {
            socket.write_all(&body).await?;
            socket.shutdown().await?;
            assert_eq!(socket.read(&mut [0]).await?, 0);
            anyhow::Ok(())
        };
        let peer = async {
            let mut remaining = body.as_slice();
            let mut sent = 2;
            let mut received = 4;
            while !remaining.is_empty() {
                let chunk = tunnel.raw(received).await?;
                assert!(!chunk.is_empty());
                remaining = remaining
                    .strip_prefix(chunk.as_slice())
                    .context("Corrupt upload")?;
                tunnel.grant(sent, chunk.len() + 16).await?;
                sent += 1;
                received += 1;
            }
            assert!(tunnel.raw(received).await?.is_empty());
            tunnel.send_bytes(sent, &[]).await?;
            tunnel.credit(received + 1, 0).await?;
            tunnel.closed(received + 2).await
        };
        tokio::try_join!(client, peer)?;
        Ok(())
    })
    .await
}

#[tokio::test]
async fn remote_half_close_still_allows_an_upload_and_fin() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let (mut socket, tunnel) = established(bridge, stream, &auth).await?;
        tunnel.send_bytes(2, &[]).await?;
        assert_eq!(socket.read(&mut [0]).await?, 0);
        tunnel.credit(4, 0).await?;
        socket.write_all(b"last").await?;
        socket.shutdown().await?;
        assert_eq!(tunnel.raw(5).await?, b"last");
        assert!(tunnel.raw(6).await?.is_empty());
        tunnel.closed(7).await
    })
    .await
}

#[tokio::test]
async fn shutdown_closes_idle_and_credit_blocked_browser_connections() -> Result<()> {
    let (mut active, mut pending) = with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let (active, _) = established(bridge, stream, &auth).await?;
        let pending = open(bridge, &connect(&auth)).await?;
        Exchange::open(stream, "byte-stream").await?;
        Ok((active, pending))
    })
    .await?;
    for socket in [&mut active, &mut pending] {
        assert_eq!(socket.read(&mut [0]).await?, 0);
    }
    Ok(())
}

#[tokio::test]
async fn rotation_retires_active_tunnels_and_stale_logins() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let (mut socket, tunnel) = established(bridge, stream, &auth).await?;
        let replacement = issue(bridge, stream, "new-password").await?;
        assert_eq!(socket.read(&mut [0]).await?, 0);
        tunnel.closed(4).await?;
        assert!(
            response(bridge, &connect(&auth))
                .await?
                .starts_with("HTTP/1.1 407 ")
        );
        established(bridge, stream, &replacement).await?;
        Ok(())
    })
    .await
}

#[tokio::test]
async fn proxy_traffic_cannot_redial_or_reuse_credentials_after_reconnect() -> Result<()> {
    let (relay, machine, roster) = endpoints().await?;
    let result = timeout(Duration::from_secs(30), async {
        let (bridge, (connection, stream)) =
            tokio::try_join!(relay.connect(roster, PIN), welcome(&machine, &relay))?;
        let auth = issue(&bridge, &stream, PASSWORD).await?;
        let (mut socket, _) = established(&bridge, &stream, &auth).await?;
        connection.close(1000, "offline");
        assert_eq!(socket.read(&mut [0]).await?, 0);
        let request = connect(&auth);
        tokio::select! {
            result = response(&bridge, &request) => assert!(result?.starts_with("HTTP/1.1 407 ")),
            _ = machine.accept() => panic!("Proxy login initiated a machine dial"),
        }

        let api = async {
            let client = reqwest::Client::builder().no_proxy().build()?;
            let response = client
                .get(format!("{}/v1/items", bridge.base_url()))
                .bearer_auth(bridge.token())
                .send()
                .await?;
            assert_eq!(response.status(), 204);
            anyhow::Ok(())
        };
        let redial = async {
            let (connection, stream) = welcome(&machine, &relay).await?;
            let (items, params) = Exchange::accept(&stream, "http").await?;
            assert_eq!(params["path"], "/v1/items");
            assert_eq!(items.request(2).await?, json!({"kind":"end"}));
            items
                .reply(
                    &[json!({"kind":"head","status":204}), json!({"kind":"end"})],
                    true,
                )
                .await?;
            anyhow::Ok((connection, stream))
        };
        let ((), (new_connection, stream)) = tokio::try_join!(api, redial)?;
        assert!(
            response(&bridge, &request)
                .await?
                .starts_with("HTTP/1.1 407 ")
        );
        let auth = issue(&bridge, &stream, PASSWORD).await?;
        established(&bridge, &stream, &auth).await?;
        bridge.shutdown().await;
        new_connection.closed().await;
        anyhow::Ok(())
    })
    .await;
    machine.close().await;
    relay.shutdown().await;
    result?
}

#[tokio::test]
async fn web_socket_upgrade_uses_the_site_handshake_and_passes_binary_bytes() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let request = format!(
            "GET http://proxy.localhost:3000/hmr HTTP/1.1\r\nHost: proxy.localhost:3000\r\n\
            Proxy-Authorization: {auth}\r\nOrigin: http://proxy.localhost:3000\r\n\
            Upgrade: websocket\r\nConnection: keep-alive, Upgrade\r\n\
            Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
        );
        let mut socket = open(bridge, &request).await?;
        let (tunnel, _) = Exchange::accept(stream, "byte-stream").await?;
        let forwarded = String::from_utf8(tunnel.raw(2).await?)?;
        assert!(forwarded.starts_with("GET http://proxy.localhost:3000/hmr HTTP/1.1\r\n"));
        assert!(forwarded.contains("origin: http://proxy.localhost:3000\r\n"));
        assert!(forwarded.contains("connection: Upgrade\r\n"));
        let accepted = b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n\
            Upgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\
            \r\n\x82\x01\xFE";
        tunnel.send_bytes(1, accepted).await?;
        let status = head(&mut socket).await?;
        assert!(status.starts_with("HTTP/1.1 101 "));
        assert!(status.contains("sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="));
        read(&mut socket, &[0x82, 1, 0xfe]).await?;
        tunnel.credit(3, accepted.len()).await?;
        let masked = [0x82, 0x81, 1, 2, 3, 4, 0xff];
        socket.write_all(&masked).await?;
        assert_eq!(tunnel.raw(4).await?, masked);
        Ok(())
    })
    .await
}
