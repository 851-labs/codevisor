use super::*;
use crate::links::Origin;
use reqwest::Client;
use serde_json::Value;

fn response(status: u16, body: Value) -> Response {
    http::Response::builder()
        .status(status)
        .body(body.to_string())
        .unwrap()
        .into()
}

fn request_body(request: RequestBuilder, url: &str) -> Value {
    let request = request.build().unwrap();
    assert_eq!(request.method(), reqwest::Method::POST);
    assert_eq!(request.url().as_str(), url);
    assert!(!request.headers().contains_key("authorization"));
    serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap()
}

fn cloud() -> Cloud {
    Cloud::from_info(
        Client::builder().no_proxy().build().unwrap(),
        Origin::parse("https://cloud.example").unwrap(),
        serde_json::from_value(json!({
            "service": "codevisor-cloud",
            "endpoints": {"api": "https://api.example", "realtime": "https://relay.example"}
        }))
        .unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn the_browser_receives_only_the_user_code_and_only_cloud_can_redeem_the_grant() {
    let cloud = cloud();
    assert_eq!(
        request_body(
            DeviceGrant::code_request(&cloud),
            "https://api.example/api/auth/device/code"
        ),
        json!({"client_id":"codevisor-machine"})
    );

    for (provider, name) in [(Provider::Apple, "apple"), (Provider::GitHub, "github")] {
        let reply = read(response(
            200,
            json!({
                "user_code": "ABCD-EFGH", "device_code": "private-fixture",
                "verification_uri_complete": "https://untrusted.example/device?user_code=OTHER",
                "interval": 5, "expires_in": 1800
            }),
        ))
        .await
        .unwrap();
        let grant = DeviceGrant::from_reply(cloud.clone(), provider, reply).unwrap();
        assert_eq!(grant.user_code, "ABCD-EFGH");
        assert_eq!(
            grant.url.as_str(),
            format!(
                "https://cloud.example/login/{name}?redirect=%2Fdevice%3Fuser_code%3DABCD-EFGH"
            )
        );
        assert_eq!(
            request_body(
                grant.token_request(),
                "https://api.example/api/auth/device/token"
            ),
            json!({
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                "client_id": "codevisor-machine",
                "device_code": "private-fixture"
            })
        );
    }
}

#[tokio::test]
async fn unusable_grants_never_open_a_browser_or_start_polling() {
    let cloud = cloud();
    for (user_code, device_code, expires_in, expected) in [
        ("ABCD&app=codevisor", "private", 60, Problem::Response),
        ("ABCD", "ABCD", 60, Problem::Response),
        ("ABCD", "", 60, Problem::Response),
        ("ABCD", "private", 0, EXPIRED),
    ] {
        let reply = read(response(
            200,
            json!({
                "user_code": user_code, "device_code": device_code,
                "interval": 0, "expires_in": expires_in
            }),
        ))
        .await
        .unwrap();
        assert_eq!(
            DeviceGrant::from_reply(cloud.clone(), Provider::GitHub, reply).err(),
            Some(expected)
        );
    }
}

#[tokio::test]
async fn polling_observes_backoff_and_requires_an_explicit_access_token() {
    let mut interval = Duration::from_secs(5);
    for (error, delay) in [
        ("authorization_pending", 5),
        ("slow_down", 10),
        ("authorization_pending", 10),
        ("slow_down", 15),
    ] {
        let pending = response(400, json!({"error":error}));
        assert!(poll_result(pending, &mut interval).await.unwrap().is_none());
        assert_eq!(interval, Duration::from_secs(delay));
    }

    let granted = response(200, json!({"access_token":"session","token_type":"Bearer"}));
    let token = poll_result(granted, &mut interval).await.unwrap().unwrap();
    assert_eq!(token.value(), "session");
    for (status, body, expected) in [
        (400, json!({"error":"access_denied"}), DENIED),
        (400, json!({"error":"expired_token"}), EXPIRED),
        (400, json!({"error":"invalid_grant"}), Problem::SignIn),
        (200, json!({"token":"unrelated"}), Problem::Response),
        (200, json!({"access_token":""}), Problem::MissingToken),
        (503, json!({"access_token":"unrelated"}), Problem::Http(503)),
    ] {
        let result = poll_result(response(status, body), &mut interval).await;
        assert_eq!(result.err(), Some(expected));
    }
}
