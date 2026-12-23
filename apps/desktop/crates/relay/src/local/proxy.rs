use super::*;
use base64::engine::general_purpose::STANDARD;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

mod admission;
mod forwarding;
mod tunnels;

const ISSUE: &str = "/v1/browser/proxy-session";
const PASSWORD: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

async fn with_bridge<T>(test: impl AsyncFnOnce(&Bridge, &MessageStream) -> Result<T>) -> Result<T> {
    let (relay, machine, roster) = endpoints().await?;
    let result = timeout(Duration::from_secs(30), async {
        let (bridge, (connection, stream)) =
            tokio::try_join!(relay.connect(roster, PIN), welcome(&machine, &relay))?;
        let result = test(&bridge, &stream).await;
        bridge.shutdown().await;
        connection.closed().await;
        result
    })
    .await;
    machine.close().await;
    relay.shutdown().await;
    result?
}

fn basic(password: &str) -> String {
    format!(
        "Basic {}",
        STANDARD.encode(format!("codevisor-browser:{password}"))
    )
}

async fn open(bridge: &Bridge, request: &str) -> Result<TcpStream> {
    let mut socket = TcpStream::connect(bridge.base_url().strip_prefix("http://").unwrap()).await?;
    socket.write_all(request.as_bytes()).await?;
    Ok(socket)
}

async fn response(bridge: &Bridge, request: &str) -> Result<String> {
    let mut socket = open(bridge, request).await?;
    let mut data = String::new();
    socket.read_to_string(&mut data).await?;
    Ok(data)
}

fn connect(auth: &str) -> String {
    format!(
        "CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\nProxy-Authorization: {auth}\r\n\r\n"
    )
}

async fn issue(bridge: &Bridge, stream: &MessageStream, password: &str) -> Result<String> {
    let body = json!({"username":"codevisor-browser","password":password});
    let client = async {
        let response = reqwest::Client::builder()
            .no_proxy()
            .build()?
            .post(format!("{}{ISSUE}", bridge.base_url()))
            .bearer_auth(bridge.token())
            .json(&())
            .send()
            .await?;
        assert_eq!(response.status(), 201);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let value: Value = response.json().await?;
        assert_eq!(value, body);
        anyhow::Ok(format!(
            "Basic {}",
            STANDARD.encode(format!(
                "{}:{}",
                value["username"].as_str().unwrap(),
                value["password"].as_str().unwrap()
            ))
        ))
    };
    let peer = async {
        let (post, params) = Exchange::accept(stream, "http").await?;
        assert_eq!(params["path"], ISSUE);
        assert_eq!(params["method"], "POST");
        assert!(params["headers"].get("authorization").is_none());
        assert_eq!(
            post.request(2).await?,
            json!({"kind":"chunk","data":"bnVsbA"})
        );
        assert_eq!(post.request(3).await?, json!({"kind":"end"}));
        let data = body.to_string();
        let (first, last) = data.split_at(data.len() / 2);
        post.reply(
            &[
                json!({"kind":"head","status":201,"headers":{"cache-control":"no-store"}}),
                json!({"kind":"chunk","data":B64.encode(first)}),
                json!({"kind":"chunk","data":B64.encode(last)}),
                json!({"kind":"end"}),
            ],
            true,
        )
        .await
    };
    let (auth, ()) = tokio::try_join!(client, peer)?;
    Ok(auth)
}

#[tokio::test]
async fn challenges_missing_and_unknown_proxy_credentials_without_dialing() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let known = basic(PASSWORD);
        for request in [
            "GET http://site.test/ HTTP/1.1\r\nHost: site.test\r\n\r\n".to_owned(),
            "CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\n\r\n".to_owned(),
            connect(&known),
        ] {
            let denied = response(bridge, &request).await?;
            assert!(denied.starts_with("HTTP/1.1 407 "));
            assert!(denied.contains("proxy-authenticate: Basic realm=\"Codevisor browser\""));
        }
        issue(bridge, stream, PASSWORD).await?;
        for auth in [
            basic("wrong"),
            format!("Bearer {}", bridge.token()),
            basic(bridge.token()),
        ] {
            assert!(
                response(bridge, &connect(&auth))
                    .await?
                    .starts_with("HTTP/1.1 407 ")
            );
        }
        issue(bridge, stream, PASSWORD).await?;
        Ok(())
    })
    .await
}

impl Exchange<'_> {
    async fn raw(&self, seq: u64) -> Result<Vec<u8>> {
        let (header, data) = frames(self.stream).await?.remove(0);
        assert_eq!(header, json!({"t":"data","seq":seq,"channelId":self.id}));
        assert!((16..=65552).contains(&data.len()));
        self.plaintext(seq, data)
    }

    async fn send_bytes(&self, seq: u64, data: &[u8]) -> Result<()> {
        let mut msg = vec![];
        self.append_data(&mut msg, seq, data.to_vec())?;
        self.stream.send(MessageKind::Binary, &msg).await
    }
}

#[tokio::test]
async fn browser_http_uses_an_uncompressed_loopback_channel_and_one_framed_request() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let http = reqwest::Client::builder()
            .proxy(
                reqwest::Proxy::http(bridge.base_url())?.basic_auth("codevisor-browser", PASSWORD),
            )
            .build()?;
        let client = async {
            let response = http
                .post("http://site.invalid/v1/path?q=%23")
                .header("origin", "http://app.invalid:3000")
                .header("authorization", "Bearer website")
                .header("cookie", "theme=light")
                .header("connection", "close, x-private-hop")
                .header("x-private-hop", "private")
                .body("hello")
                .send()
                .await?;
            assert_eq!(response.status(), 201);
            assert_eq!(response.headers().get_all("set-cookie").iter().count(), 2);
            assert_eq!(response.text().await?, "world");
            anyhow::Ok(())
        };
        let peer = async {
            let (tunnel, params) = Exchange::accept(stream, "byte-stream").await?;
            assert_eq!(params, json!({"service":"codevisor-loopback","version":1}));
            let mut bytes = tunnel.raw(2).await?;
            let mut seq = 3;
            while !bytes.ends_with(b"\r\n\r\nhello") {
                bytes.extend(tunnel.raw(seq).await?);
                seq += 1;
            }
            let message = String::from_utf8(bytes)?;
            assert!(message.starts_with("POST http://site.invalid/v1/path?q=%23 HTTP/1.1\r\n"));
            for field in [
                "host: site.invalid",
                "origin: http://app.invalid:3000",
                "authorization: Bearer website",
                "cookie: theme=light",
                &format!("proxy-authorization: {auth}"),
            ] {
                assert!(message.lines().any(|line| line == field));
            }
            assert!(!message.contains(bridge.token()));
            assert!(!message.contains("x-private-hop"));
            let response = b"HTTP/1.1 201 Created\r\nContent-Length: 5\r\n\
                Set-Cookie: one=1\r\nSet-Cookie: two=2\r\n\r\nworld";
            tunnel.send_bytes(1, response).await
        };
        tokio::try_join!(client, peer)?;
        Ok(())
    })
    .await
}
