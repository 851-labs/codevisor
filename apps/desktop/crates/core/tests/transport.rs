use desktop_core::{Client, ServerError};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
    },
};

#[tokio::test]
async fn authenticated_http_writes_receive_acknowledgements_and_preserve_server_errors() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = Client::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        Some("one-time".into()),
    )
    .unwrap();
    let respond = tokio::spawn(async move {
        for response in [
            "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n{\"message\":\"Newer version exists\"}",
        ] {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut headers).await.unwrap() > 0);
            }
            assert!(headers.starts_with("PATCH /v1/sessions/id HTTP/1.1\r\n"));
            assert!(
                headers
                    .to_ascii_lowercase()
                    .contains("\r\nauthorization: bearer one-time\r\n")
            );
            let mut body = [0u8; 16];
            reader.read_exact(&mut body).await.unwrap();
            assert_eq!(&body, br#"{"title":"Chat"}"#);
            reader
                .get_mut()
                .write_all(response.as_bytes())
                .await
                .unwrap();
        }
    });
    let body = json!({"title":"Chat"});
    client.patch::<()>("/v1/sessions/id", &body).await.unwrap();
    let error = client
        .patch::<Value>("/v1/sessions/id", &body)
        .await
        .unwrap_err();
    let error = error
        .downcast_ref::<ServerError>()
        .unwrap_or_else(|| panic!("expected the server's conflict response, got {error:#}"));
    assert_eq!(error.status, 409);
    assert_eq!(error.message, "Newer version exists");
    respond.await.unwrap();
}

#[tokio::test]
async fn authenticated_event_socket_uses_headers_and_resumes_from_cursor() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = Client::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        Some("example".into()),
    )
    .unwrap();
    let respond = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let mut socket = accept_hdr_async(socket, |request: &Request, response: Response| {
            assert_eq!(request.uri(), "/v1/events/socket?since=35&sync=1");
            assert_eq!(request.headers()["authorization"], "Bearer example");
            Ok(response)
        })
        .await
        .unwrap();
        futures_util::SinkExt::send(&mut socket, Message::text("ready"))
            .await
            .unwrap();
    });
    let mut socket = client
        .socket("/v1/events/socket?since=35&sync=1")
        .await
        .unwrap();
    assert_eq!(
        socket.next().await.unwrap().unwrap().into_text().unwrap(),
        "ready"
    );
    respond.await.unwrap();
}
