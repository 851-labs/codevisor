#![cfg(target_os = "macos")]

use desktop_control::{ClientContext, Command, HostMachine, PageRequest, WindowIdentity, start};
use desktop_core::Client;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::{
    net::{TcpListener, TcpStream},
    time::{Duration, timeout},
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
        protocol::frame::coding::CloseCode,
    },
};

async fn accept(listener: &TcpListener, id: &str) -> WebSocketStream<TcpStream> {
    let (socket, _) = listener.accept().await.unwrap();
    accept_hdr_async(socket, |request: &Request, response: Response| {
        assert_eq!(
            request.uri().to_string(),
            format!("/v1/clients/{id}/socket")
        );
        assert_eq!(request.headers()["authorization"], "Bearer test-only");
        Ok(response)
    })
    .await
    .unwrap()
}

async fn frame(socket: &mut WebSocketStream<TcpStream>) -> Value {
    let Message::Binary(bytes) = socket.next().await.unwrap().unwrap() else {
        panic!("Expected binary client frame")
    };
    serde_json::from_slice(&bytes).unwrap()
}

fn client(listener: &TcpListener) -> Client {
    Client::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        Some("test-only".into()),
    )
    .unwrap()
}

#[tokio::test]
async fn authenticated_window_serializes_commands_until_ui_acknowledgement() {
    timeout(Duration::from_secs(15), exercise_window())
        .await
        .unwrap();
}

async fn exercise_window() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = HostMachine {
        machine_id: "machine-local".into(),
        name: "Local".into(),
    };
    let mut connection = WindowIdentity::new()
        .start(client(&listener), Some(host))
        .unwrap();
    let id = &connection.client_id;
    assert_eq!(uuid::Uuid::parse_str(id).unwrap().to_string(), *id);
    let mut socket = accept(&listener, id).await;
    let hello = frame(&mut socket).await;
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["platform"], "macos");
    assert_eq!(
        hello["runsOn"],
        json!({"machineId":"machine-local","name":"Local"})
    );
    assert!(
        hello["name"]
            .as_str()
            .unwrap()
            .ends_with(&format!(" ({})", id[..8].to_uppercase()))
    );

    socket
        .send(Message::text(
            r#"{"requestId":"bad","method":"navigate","navigation":{"workspaceId":"notes-pane"}}"#,
        ))
        .await
        .unwrap();
    assert_eq!(
        frame(&mut socket).await,
        json!({"type":"response","requestId":"bad","error":"Invalid navigate request"})
    );

    socket.send(Message::text(r#"{"requestId":"open","method":"page","page":{"page":"settings","section":"general"}}"#)).await.unwrap();
    let request = connection.requests.recv().await.unwrap();
    assert_eq!(
        request.command,
        Command::Page(PageRequest::Settings {
            section: Some("general".into())
        })
    );
    socket
        .send(Message::binary(
            br#"{"requestId":"read","method":"context"}"#.to_vec(),
        ))
        .await
        .unwrap();
    socket.send(Message::Ping(vec![7].into())).await.unwrap();
    assert_eq!(
        socket.next().await.unwrap().unwrap(),
        Message::Pong(vec![7].into())
    );
    assert!(connection.requests.is_empty());

    request
        .reply
        .send(Err("Dismiss the sheet first".into()))
        .unwrap();
    assert_eq!(
        frame(&mut socket).await,
        json!({"type":"response","requestId":"open","error":"Dismiss the sheet first"})
    );
    let request = connection.requests.recv().await.unwrap();
    assert_eq!(request.command, Command::Context);
    request
        .reply
        .send(Ok(ClientContext {
            is_active: true,
            ..Default::default()
        }))
        .unwrap();
    assert_eq!(
        frame(&mut socket).await,
        json!({"type":"response","requestId":"read","context":{"isActive":true,"workspaces":[]}})
    );
    drop(connection);
    assert!(
        matches!(socket.next().await.unwrap().unwrap(),Message::Close(Some(close)) if close.code==CloseCode::Away)
    );
}

#[tokio::test]
async fn disconnect_invalidates_pending_reply_and_reconnects_with_the_same_window_id() {
    timeout(Duration::from_secs(15), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut connection = start(client(&listener)).unwrap();
        let mut socket = accept(&listener, &connection.client_id).await;
        let hello = frame(&mut socket).await;
        assert!(hello.get("runsOn").is_none());
        socket
            .send(Message::text(
                r#"{"requestId":"old","method":"window","window":{"action":"focus"}}"#,
            ))
            .await
            .unwrap();
        let mut request = connection.requests.recv().await.unwrap();
        socket.close(None).await.unwrap();
        request.reply.closed().await;
        let mut new_socket = accept(&listener, &connection.client_id).await;
        assert_eq!(frame(&mut new_socket).await, hello);
        new_socket
            .send(Message::text(r#"{"requestId":"new","method":"context"}"#))
            .await
            .unwrap();
        let request = connection.requests.recv().await.unwrap();
        assert_eq!(request.command, Command::Context);
        drop(request);
        assert_eq!(
            frame(&mut new_socket).await,
            json!({"type":"response","requestId":"new","error":"UI control is unavailable"})
        );
        drop(connection);
        assert!(matches!(
            new_socket.next().await.unwrap().unwrap(),
            Message::Close(_)
        ));
    })
    .await
    .unwrap();
}

#[test]
fn remote_control_refuses_insecure_or_unauthenticated_origins_before_spawning() {
    assert!(Client::new("http://localhost.example.invalid", Some("test-only".into())).is_err());
    for base in [
        "http://localhost.example.invalid",
        "https://example.invalid",
    ] {
        assert!(start(Client::new(base, None).unwrap()).is_none());
    }
}
