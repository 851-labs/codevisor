use super::*;

async fn denied(
    bridge: &Bridge,
    stream: &MessageStream,
    request: &str,
    expected: u16,
) -> Result<()> {
    tokio::select! {
        reply = response(bridge, request) => {
            let value = reply?;
            assert!(value.starts_with(&format!("HTTP/1.1 {expected} ")),
                "Unexpected status {:?}", value.lines().next());
            assert!(!value.contains(bridge.token()) && !value.contains(PASSWORD));
        }
        _ = frames(stream) => panic!("Denied request reached the machine"),
    }
    Ok(())
}

#[tokio::test]
async fn api_and_proxy_authentication_cannot_cross_routes() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        let host = bridge.base_url().strip_prefix("http://").unwrap();
        let api = format!("POST {ISSUE} HTTP/1.1\r\nHost: {host}\r\n");
        let bearer = format!("Authorization: Bearer {}\r\n", bridge.token());
        let proxy = format!("Proxy-Authorization: {auth}\r\n");
        for headers in [
            proxy.clone(),
            format!("Authorization: {auth}\r\n"),
            format!("{bearer}{proxy}"),
            format!("{bearer}{bearer}"),
            format!("{bearer}Origin: https://app.test\r\n"),
            format!("{bearer}Host: {host}\r\n"),
        ] {
            denied(bridge, stream, &format!("{api}{headers}\r\n"), 403).await?;
        }
        let site = "GET http://site.test/v1/info HTTP/1.1\r\nHost: site.test\r\n";
        let duplicate = format!("{site}{proxy}{proxy}\r\n");
        denied(bridge, stream, &duplicate, 407).await?;
        for credentials in [bearer, format!("Authorization: {auth}\r\n")] {
            denied(
                bridge,
                stream,
                &format!("{site}{proxy}{credentials}\r\n"),
                403,
            )
            .await?;
        }
        issue(bridge, stream, PASSWORD).await?;
        Ok(())
    })
    .await
}

#[tokio::test]
async fn rejects_invalid_destinations_and_ambiguous_proxy_headers_before_open() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let auth = issue(bridge, stream, PASSWORD).await?;
        for (method, target, host) in [
            ("CONNECT", "test.invalid", "test.invalid"),
            ("CONNECT", "test.invalid:0", "test.invalid:0"),
            ("CONNECT", "test.invalid:65536", "test.invalid:65536"),
            ("CONNECT", "name@test.invalid:443", "test.invalid:443"),
            ("CONNECT", "http://test.invalid:443/", "test.invalid:443"),
            ("CONNECT", "test.invalid:443", "else.test:443"),
            ("GET", "https://test.invalid/", "test.invalid"),
            ("GET", "http://a:b@test.invalid/", "test.invalid"),
            ("GET", "http://test.invalid:0/", "test.invalid:0"),
            ("GET", "http://test.invalid/", "test.invalid:80:80"),
            ("GET", "http://test.invalid/", "else.test"),
            ("TRACE", "http://test.invalid/", "test.invalid"),
        ] {
            let request = format!(
                "{method} {target} HTTP/1.1\r\nHost: {host}\r\nProxy-Authorization: {auth}\r\n\r\n"
            );
            denied(bridge, stream, &request, 400).await?;
        }
        let host = bridge.base_url().strip_prefix("http://").unwrap();
        let request = format!(
            "CONNECT {host} HTTP/1.1\r\nHost: {host}\r\nProxy-Authorization: {auth}\r\n\r\n"
        );
        denied(bridge, stream, &request, 403).await?;
        let site = format!(
            "GET http://site.test/ HTTP/1.1\r\nHost: site.test\r\nProxy-Authorization: {auth}\r\n"
        );
        for (header, status) in [
            ("Host: site.test", 400),
            ("Origin: http://site.test/path", 403),
            ("Origin: null\r\nOrigin: http://site.test", 403),
            ("Authorization: Bearer a\r\nAuthorization: Bearer b", 403),
            ("Connection: proxy-authorization", 400),
            ("Connection: upgrade\r\nUpgrade: h2c", 400),
            ("Transfer-Encoding: gzip, chunked", 400),
            ("Trailer: Proxy-Authorization", 400),
        ] {
            denied(bridge, stream, &format!("{site}{header}\r\n\r\n"), status).await?;
        }
        for header in [
            "Origin: http://site.test",
            "Content-Length: 4",
            "Cookie: site",
        ] {
            let request = connect(&auth).replace("\r\n\r\n", &format!("\r\n{header}\r\n\r\n"));
            denied(bridge, stream, &request, 400).await?;
        }
        issue(bridge, stream, PASSWORD).await?;
        Ok(())
    })
    .await
}

async fn reply(
    bridge: &Bridge,
    stream: &MessageStream,
    method: &str,
    path: &str,
    status: u16,
    body: &str,
) -> Result<String> {
    let host = bridge.base_url().strip_prefix("http://").unwrap();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {}\r\n\r\n",
        bridge.token()
    );
    let mut socket = open(bridge, &request).await?;
    let (post, params) = Exchange::accept(stream, "http").await?;
    assert_eq!(params["method"], method);
    assert_eq!(params["path"], path);
    assert_eq!(post.request(2).await?, json!({"kind":"end"}));
    post.reply(
        &[
            json!({"kind":"head","status":status}),
            json!({"kind":"chunk","data":B64.encode(body)}),
            json!({"kind":"end"}),
        ],
        true,
    )
    .await?;
    let mut result = String::new();
    socket.read_to_string(&mut result).await?;
    Ok(result)
}

#[tokio::test]
async fn only_the_successful_session_post_registers_bounded_complete_credentials() -> Result<()> {
    with_bridge(async |bridge, stream| {
        let credentials = json!({"username":"codevisor-browser","password":PASSWORD}).to_string();
        let auth = basic(PASSWORD);
        for (method, path, status) in [
            ("GET", ISSUE, 200),
            ("POST", "/v1/browser/proxy-session?test", 201),
            ("POST", "/v1/browser/state/cookies", 201),
            ("POST", ISSUE, 403),
        ] {
            let api = reply(bridge, stream, method, path, status, &credentials).await?;
            assert!(api.starts_with(&format!("HTTP/1.1 {status} ")));
            denied(bridge, stream, &connect(&auth), 407).await?;
        }
        for body in [
            r#"{"username":"codevisor-browser","password":""}"#.to_owned(),
            r#"{"username":"a:b","password":"value"}"#.to_owned(),
            r#"{"username":"codevisor-browser","password":"bad\nvalue"}"#.to_owned(),
            format!("{credentials} trailing"),
            format!("{credentials}{}", " ".repeat(4096)),
        ] {
            let api = reply(bridge, stream, "POST", ISSUE, 201, &body).await?;
            assert!(api.starts_with("HTTP/1.1 502 "));
            assert!(!api.contains(PASSWORD));
            denied(bridge, stream, &connect(&auth), 407).await?;
        }
        let valid = reply(bridge, stream, "POST", ISSUE, 201, &credentials).await?;
        assert!(valid.contains("cache-control: no-store"));
        Ok(())
    })
    .await
}
