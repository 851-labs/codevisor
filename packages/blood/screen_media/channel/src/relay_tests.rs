//! A viewer and a host that only a relay can bring together, as two homes behind their routers.
use super::*;
use base64::Engine;
use iroh_relay::server::{
    testing::self_signed_tls_certs_and_config, AllowAll, CertConfig, QuicConfig, RelayConfig,
    Server, ServerConfig, TlsConfig,
};
use std::net::Ipv4Addr;

async fn relay() -> Result<(Server, String, u16, String)> {
    let (certs, server_config) = self_signed_tls_certs_and_config();
    let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
    relay.tls = Some(TlsConfig::new(
        (Ipv4Addr::LOCALHOST, 0),
        CertConfig::Manual { server_config },
    ));
    relay.access = Arc::new(AllowAll);
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    config.quic = Some(QuicConfig::new((Ipv4Addr::LOCALHOST, 0)));
    let server = Server::spawn(config).await?;
    let port = server.https_addr().context("no port")?.port();
    let quic = server.quic_addr().context("no QUIC")?.port();
    let body = base64::engine::general_purpose::STANDARD.encode(certs[0].as_ref());
    let anchor = format!("-----BEGIN CERTIFICATE-----\n{body}\n-----END CERTIFICATE-----\n");
    Ok((server, format!("https://localhost:{port}"), quic, anchor))
}

#[tokio::test]
async fn a_screen_crosses_a_relay_when_nothing_direct_gets_through() -> Result<()> {
    timeout(Duration::from_secs(20), async {
        let (_server, url, quic, anchor) = relay().await?;
        let host = network::behind_relay(&url, quic, &anchor).await?;
        let viewer = network::behind_relay(&url, quic, &anchor).await?;
        host.endpoint.online(Duration::from_secs(10)).await?;
        viewer.endpoint.online(Duration::from_secs(10)).await?;
        let addr = host.address().await;
        ensure!(addr.relay_url.is_some());
        let here = viewer.address().await;
        let offer = start(&viewer, &here, &json!({"hostKey": addr.endpoint_id, "nonce": "a".repeat(64),
            "viewerId": "12345678-1234-1234-1234-123456789abc", "displayId": ""}))?;
        ensure!(offer["media"]["relayUrl"].is_string());
        let visitor = network::expect(&viewer.endpoint.endpoint_id(), "scratch");
        let receive = async {
            let network::Visitor { connection, control, .. } = visitor.await?;
            control.send(MessageKind::Binary, &[1]).await?;
            let mut streams = vec![control];
            for _ in 2..=8 {
                streams.push(connection.accept_message_stream().await?);
            }
            streams[3].send(MessageKind::Binary, b"ready").await?;
            Ok::<_, anyhow::Error>((connection, streams))
        };
        let grant = json!({"endpointId": addr.endpoint_id, "relayUrl": addr.relay_url,
            "directAddrs": [], "token": "scratch"});
        let (_kept, mut session) =
            tokio::try_join!(receive, connect(&viewer, &addr.endpoint_id, &grant))?;
        let mut inbox = session.inbox.take().context("inbox")?;
        ensure!(inbox.recv().await.context("nothing came")? == b"\x04ready");
        let paths = session.connection.paths();
        ensure!(!paths.is_empty() && paths.iter().all(|path| path.is_relay));
        Ok(())
    })
    .await?
}
