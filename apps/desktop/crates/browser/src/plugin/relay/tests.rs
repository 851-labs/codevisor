use super::*;
use crate::plugin::Plugin;
use http_body_util::Full;
use hyper::header::{AUTHORIZATION, HOST, ORIGIN};

fn access(launch: &str) -> Access {
    Access {
        host: "127.0.0.1:49123".into(),
        prefix: "/private".into(),
        launch: Url::parse(&format!("http://127.0.0.1:49200/v1/plugins/{launch}")).unwrap(),
    }
}

fn request(method: Method, target: &str) -> Request<()> {
    let mut builder = Request::builder()
        .method(method.clone())
        .uri(target)
        .header(HOST, "127.0.0.1:49123");
    if method == Method::POST {
        builder = builder
            .header(CONTENT_TYPE, "application/json")
            .header(APP_TOKEN, "session.key");
    }
    builder.body(()).unwrap()
}

#[test]
fn a_sandboxed_mount_accepts_only_its_literal_loopback_authority() {
    let mut access = access("apps/view?token=launch.key");
    access.host = "[::1]:49123".into();
    let target = "/private/v1/plugins/apps/view/tools/list?token=session.key";
    let mut request = request(Method::POST, target);
    for host in ["localhost:49123", "127.0.0.1:49123", "[::1]:49124"] {
        request.headers_mut().insert(HOST, host.parse().unwrap());
        assert!(access.route(&request).is_none());
    }
    request
        .headers_mut()
        .insert(HOST, access.host.parse().unwrap());
    for origin in ["null", "http://localhost:49123", "http://[::1]:49124"] {
        request
            .headers_mut()
            .insert(ORIGIN, origin.parse().unwrap());
        assert!(access.route(&request).is_none());
    }
    request
        .headers_mut()
        .insert(ORIGIN, "http://[::1]:49123".parse().unwrap());
    assert_eq!(
        access.route(&request),
        Some("/v1/plugins/apps/view/tools/list?token=session.key")
    );
}

#[test]
fn app_and_pane_support_distinct_launch_and_session_tokens() {
    for (shell, session, query) in [
        (
            "apps/view%2F1?token=launch.key",
            "apps/view%2F1",
            "?token=session.key",
        ),
        ("panes/launch.key/", "panes/session.key", ""),
    ] {
        let access = access(shell);
        let call = |method, path: &str| {
            let req = request(method, &format!("/private/v1/plugins/{path}"));
            assert_eq!(access.route(&req).unwrap(), format!("/v1/plugins/{path}"));
        };
        call(Method::GET, shell);
        call(Method::GET, &format!("{session}/frame{query}"));
        for action in [
            "log",
            "model-context",
            "tools/list",
            "tools/call",
            "resources/read",
        ] {
            call(Method::POST, &format!("{session}/{action}{query}"));
        }
    }
}

#[test]
fn origin_capability_and_exact_action_are_all_required() {
    let access = access("apps/view?token=launch.key");
    let target = "/private/v1/plugins/apps/view/tools/call?token=session.key";
    for path in [
        "/private/v1/info",
        "/private/v1/plugins/apps/view/token",
        "/v1/plugins/apps/view/tools/call?token=session.key",
        "/private/v1/plugins/apps/other/tools/call?token=session.key",
        "/private/v1/plugins/apps/view/tools/call?token=other",
        "/private/v1/plugins/apps/view/tools/call?token=session.key&token=other",
        "/private/v1/plugins/apps/view/../view/tools/call?token=session.key",
        "/private/v1/plugins/apps/view/tools%2Fcall?token=session.key",
        "/private/v1/plugins/apps/view/tools/call/extra?token=session.key",
        "/private/v1/plugins/panes/session.key/tools/call",
        "http://outside.invalid/private/v1/plugins/apps/view/tools/call?token=session.key",
    ] {
        assert!(access.route(&request(Method::POST, path)).is_none());
    }
    for method in [Method::GET, Method::PATCH, Method::DELETE, Method::OPTIONS] {
        assert!(access.route(&request(method, target)).is_none());
    }
    for (header, value) in [
        (HOST, "localhost:49123"),
        (ORIGIN, "https://elsewhere.invalid"),
        (AUTHORIZATION, "Bearer anything"),
        (CONTENT_TYPE, "text/plain"),
    ] {
        let mut req = request(Method::POST, target);
        req.headers_mut().insert(header, value.parse().unwrap());
        assert!(access.route(&req).is_none());
    }
}

#[tokio::test]
async fn a_plugin_only_sees_its_mounted_origin_and_cannot_reach_authenticated_api_routes() {
    let machine = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = Client::remote(
        &format!("http://{}", machine.local_addr().unwrap()),
        "bridge-only".into(),
    )
    .unwrap();
    let server = tokio::spawn(async move {
        for expected in [
            "/v1/plugins/apps/view/token",
            "/v1/plugins/apps/view",
            "/v1/plugins/apps/view/tools/list",
        ] {
            let socket = machine.accept().await.unwrap().0;
            let service = service_fn(move |req: Request<Incoming>| async move {
                assert_eq!(req.headers()[AUTHORIZATION], "Bearer bridge-only");
                assert!(!req.headers().contains_key("cookie"));
                assert!(!req.headers().contains_key("referer"));
                assert_eq!(req.uri().path(), expected);
                let value = if expected.ends_with("/token") {
                    r#"{"url":"/v1/plugins/apps/view?token=launch.key"}"#
                } else if expected.ends_with("/list") {
                    assert_eq!(req.headers()[APP_TOKEN], "session.key");
                    assert_eq!(req.into_body().collect().await.unwrap().to_bytes(), "{}");
                    "tools"
                } else {
                    "page"
                };
                Ok::<_, Infallible>(
                    Response::builder()
                        .header("content-security-policy", "default-src 'none'")
                        .header("set-cookie", "private=value")
                        .header("x-ignored", "machine details")
                        .body(Full::new(Bytes::from_static(value.as_bytes())))
                        .unwrap(),
                )
            });
            http1::Builder::new()
                .keep_alive(false)
                .serve_connection(TokioIo::new(socket), service)
                .await
                .unwrap();
        }
    });
    let launch = Plugin::from_pane("plugin-app".into(), "app".into(), Some("view".into()))
        .unwrap()
        .launch(&client, false)
        .await
        .unwrap();
    assert_ne!(launch.url.origin().ascii_serialization(), client.base_url());
    assert!(!launch.url.as_str().contains("bridge-only"));
    let prefix = launch.url.as_str().split("/v1/").next().unwrap();
    let capability = launch.url.path().split('/').nth(1).unwrap();
    assert!(
        launch
            .external(&format!("https://outside.invalid/{capability}"))
            .is_none()
    );
    let browser = reqwest::Client::builder().no_proxy().build().unwrap();
    let forbidden = browser
        .get(format!("{prefix}/v1/info"))
        .send()
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    let shell = browser
        .get(launch.url.clone())
        .header("cookie", "never=pass")
        .header("referer", "http://another.invalid/")
        .send()
        .await
        .unwrap();
    assert_eq!(
        shell.headers()["content-security-policy"],
        "default-src 'none'"
    );
    assert_eq!(shell.headers()["referrer-policy"], "no-referrer");
    assert!(!shell.headers().contains_key("set-cookie"));
    assert!(!shell.headers().contains_key("x-ignored"));
    assert_eq!(shell.text().await.unwrap(), "page");
    let tools = browser
        .post(format!(
            "{prefix}/v1/plugins/apps/view/tools/list?token=session.key"
        ))
        .header(APP_TOKEN, "session.key")
        .header(CONTENT_TYPE, "application/json")
        .header(ORIGIN, launch.url.origin().ascii_serialization())
        .body("{}")
        .send()
        .await
        .unwrap();
    assert_eq!(tools.text().await.unwrap(), "tools");
    server.await.unwrap();
    let mount = launch.mount.as_ref().unwrap().listener.abort_handle();
    drop(launch);
    timeout(Duration::from_secs(2), async {
        while !mount.is_finished() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("dropping the last view must shut down its local listener");
}
