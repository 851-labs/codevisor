use super::*;

async fn finish(tunnel: &Exchange<'_>, mut seq: u64) -> Result<()> {
    loop {
        let (frame, data) = frames(tunnel.stream).await?.remove(0);
        assert_eq!(frame["channelId"], tunnel.id);
        assert_eq!(frame["seq"], seq);
        match frame["t"].as_str() {
            Some("close") => return Ok(()),
            Some("credit") => assert!(data.is_empty()),
            Some("data") => assert!(tunnel.plaintext(seq, data)?.is_empty()),
            _ => panic!("Unexpected browser stream frame"),
        }
        seq += 1;
    }
}

#[tokio::test]
async fn chunked_upload_cannot_append_an_unchecked_api_request() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let request = format!(
            "POST http://site.test/upload HTTP/1.1\r\nHost: site.test\r\n\
            Proxy-Authorization: {auth}\r\nTransfer-Encoding: chunked\r\n\
            Proxy-Connection: keep-alive\r\n\r\n1\r\nx\r\n0\r\n\r\n\
            GET /v1/info HTTP/1.1\r\nHost: localhost\r\n\r\n"
        );
        let mut socket = open(bridge, &request).await?;
        let (tunnel, _) = Exchange::accept(stream, "byte-stream").await?;
        let mut forwarded = Vec::new();
        let mut seq = 2;
        while !forwarded.ends_with(b"0\r\n\r\n") {
            let chunk = tunnel.raw(seq).await?;
            assert!(!chunk.is_empty());
            forwarded.extend(chunk);
            assert!(!forwarded.windows(8).any(|s| s == b"/v1/info"));
            seq += 1;
        }
        let message = String::from_utf8(forwarded)?;
        assert!(message.contains("transfer-encoding: chunked\r\n"));
        assert!(message.ends_with("\r\n\r\n1\r\nx\r\n0\r\n\r\n"));
        assert!(!message.contains("proxy-connection") && !message.contains("content-length"));
        tunnel
            .send_bytes(1, b"HTTP/1.1 204 No Content\r\n\r\n")
            .await?;
        let mut reply = String::new();
        socket.read_to_string(&mut reply).await?;
        assert!(reply.starts_with("HTTP/1.1 204 "));
        assert!(reply.contains("connection: close"));
        finish(&tunnel, seq).await
    })
    .await
}

async fn read_body(response: &mut reqwest::Response, mut expected: &[u8]) -> Result<()> {
    while !expected.is_empty() {
        let chunk = response.chunk().await?.context("Early end of response")?;
        expected = expected
            .strip_prefix(chunk.as_ref())
            .context("Corrupt response")?;
    }
    Ok(())
}

#[tokio::test]
async fn streamed_response_and_full_size_byte_frames_arrive_before_end() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let client = reqwest::Client::builder()
            .proxy(
                reqwest::Proxy::http(bridge.base_url())?.basic_auth("codevisor-browser", PASSWORD),
            )
            .build()?;
        let request = client.get("http://[::1]:3030/live").send();
        let peer = async {
            let (tunnel, _) = Exchange::accept(stream, "byte-stream").await?;
            let message = String::from_utf8(tunnel.raw(2).await?)?;
            assert!(message.starts_with("GET http://[::1]:3030/live HTTP/1.1"));
            assert!(message.contains(&auth));
            tunnel
                .send_bytes(1, b"HTTP/1.1 200 OK\r\nContent-Length: 65542\r\n\r\nfirst")
                .await?;
            anyhow::Ok(tunnel)
        };
        let (mut response, tunnel) = tokio::try_join!(async { Ok(request.await?) }, peer)?;
        read_body(&mut response, b"first").await?;
        let block = vec![255u8; 65536];
        tunnel.send_bytes(2, &block).await?;
        read_body(&mut response, &block).await?;
        tunnel.send_bytes(3, b"!").await?;
        assert_eq!(response.bytes().await?.as_ref(), b"!");
        Ok(())
    })
    .await
}

#[tokio::test]
async fn rejected_connect_drops_early_bytes_and_revokes_the_rejected_login() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let mut socket = open(bridge, &(connect(&auth) + "GET /v1/info HTTP/1.1\r\n\r\n")).await?;
        let (tunnel, _) = Exchange::accept(stream, "byte-stream").await?;
        let request = String::from_utf8(tunnel.raw(2).await?)?;
        assert!(request.starts_with("CONNECT ") && !request.contains("GET /v1"));
        tunnel
            .send_bytes(
                1,
                b"HTTP/1.1 407 Proxy Authentication Required\r\n\
            Proxy-Authenticate: Basic realm=\"Codevisor browser\"\r\nContent-Length: 0\r\n\r\n",
            )
            .await?;
        let mut reply = String::new();
        socket.read_to_string(&mut reply).await?;
        assert!(reply.starts_with("HTTP/1.1 407 "));
        finish(&tunnel, 3).await?;
        let next = response(bridge, &connect(&auth)).await?;
        assert!(next.starts_with("HTTP/1.1 407 "));
        issue(bridge, stream, PASSWORD).await?;
        Ok(())
    })
    .await
}

#[tokio::test]
async fn unsolicited_or_mismatched_websocket_upgrade_never_exposes_raw_bytes() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        for upgrade in [
            "",
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n",
        ] {
            let request = format!(
                "GET http://site.test/ HTTP/1.1\r\nHost: site.test\r\n\
                 Proxy-Authorization: {auth}\r\n{upgrade}\r\nextra"
            );
            let mut socket = open(bridge, &request).await?;
            let (tunnel, _) = Exchange::accept(stream, "byte-stream").await?;
            let head = String::from_utf8(tunnel.raw(2).await?)?;
            assert!(head.ends_with("\r\n\r\n"));
            let invalid = b"HTTP/1.1 101 Switching Protocols\r\n\
                Connection: Upgrade\r\nUpgrade: websocket\r\n\
                Sec-WebSocket-Accept: AAAAAAAAAAAAAAAAAAAAAAAAAAA=\r\n\r\nunexpected";
            tunnel.send_bytes(1, invalid).await?;
            let mut reply = String::new();
            socket.read_to_string(&mut reply).await?;
            assert!(reply.starts_with("HTTP/1.1 502 "));
            assert!(!reply.contains("unexpected"));
            finish(&tunnel, 3).await?;
        }
        Ok(())
    })
    .await
}
