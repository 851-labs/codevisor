use super::*;
use desktop_callbacks::{Kind, classify};

const SCHEME: &str = "codevisor-dev-f012345678";
const FLOW: &str = "0123456789abcdefGHIJKLMNOPQRST-_";
const NONCE: &str = "0123456789abcd-_";

fn state() -> String {
    format!("{FLOW}.{SCHEME}.{NONCE}")
}

fn start(state: &str) -> Url {
    Url::parse_with_params("https://provider.test/start", [("state", state)]).unwrap()
}

fn login() -> Callback {
    Callback::new(&start(&state()), SCHEME, FLOW).unwrap()
}

fn callback(fields: &str) -> String {
    format!("{SCHEME}://plugin-oauth?state={}&{fields}", state())
}

#[track_caller]
fn assert_settings_accepts(form: &Form, url: &str, expected: bool) {
    let values = Values([("url".to_owned(), url.to_owned())].into());
    assert_eq!(form.action(&values).is_ok(), expected);
    assert_eq!(form.on_url.as_ref().unwrap()(url).is_some(), expected);
}

#[test]
fn server_state_and_escaped_code_round_trip_through_completion() {
    let url = format!(
        "{SCHEME}://plugin-oauth/?code=a%2Bb%3Dc%26d%252F&state={}",
        state()
    );
    assert_eq!(classify(&url, SCHEME), Some(Kind::PluginOAuth));
    #[cfg(any(target_os = "linux", windows))]
    {
        let profile = "0123456789abcdef0123456789abcdef";
        let args =
            ["--codevisor-callback", SCHEME, profile, url.as_str()].map(std::ffi::OsString::from);
        assert!(desktop_callbacks::Launch::parse(args).unwrap().is_some());
    }
    let Return::Authorized(Call::Post(path, body)) = login().complete(&url).unwrap() else {
        panic!()
    };
    assert_eq!(path, "/v1/plugins/oauth/complete");
    assert_eq!(
        body,
        json!({"callbackUrl": callback("code=a%2Bb%3Dc%26d%252F")})
    );
}

#[test]
fn provider_denial_only_consumes_the_matching_flow_and_drops_untrusted_detail() {
    let login = login();
    let url = callback("error=denied&error_description=Not+allowed+%E2%80%94+private");
    assert_eq!(classify(&url, SCHEME), Some(Kind::PluginOAuth));
    let Return::Denied(Call::Post(path, body)) = login.complete(&url).unwrap() else {
        panic!()
    };
    assert_eq!(path, "/v1/plugins/oauth/complete");
    assert_eq!(
        body,
        json!({"callbackUrl": callback("error=access_denied")})
    );
    assert!(login.complete(&format!("{url}&error=another")).is_none());
    assert!(
        login
            .complete(&url.replace(NONCE, &"n".repeat(16)))
            .is_none()
    );
}

#[test]
fn valid_links_for_a_different_session_are_forwardable_but_do_not_finish_sign_in() {
    let form = login().form();
    let url = callback("code=test");
    for stale in [
        url.replace(FLOW, &"f".repeat(32)),
        url.replace(NONCE, &"n".repeat(16)),
    ] {
        assert_eq!(classify(&stale, SCHEME), Some(Kind::PluginOAuth));
        assert_settings_accepts(&form, &stale, false);
    }
    assert_settings_accepts(&form, &url, true);
}

#[test]
fn forwarding_and_both_settings_entry_points_reject_ambiguous_links_before_url_normalization() {
    let form = login().form();
    let url = callback("code=test");
    for invalid in [
        url.replacen(SCHEME, "codevisor", 1),
        url.replace("plugin-oauth", "plugin-oauth.test"),
        url.replace("plugin-oauth", "user@plugin-oauth"),
        url.replace("plugin-oauth", "@plugin-oauth"),
        url.replace("plugin-oauth", "plugin-oauth:443"),
        url.replace("plugin-oauth", "plugin-oauth/path"),
        url.replace("plugin-oauth", "plugin-oauth/path/%2e%2e"),
        url.replace("state=", "%73tate="),
        format!("{url}&state={}", state()),
        format!("{url}&code=x"),
        format!("{url}&error=denied"),
        format!("{url}&extra=x"),
        format!("{url}#fragment"),
        format!("{url}\n"),
        callback("code="),
        callback("error="),
        callback("code=test&error_description=unexpected"),
        callback("code=bad+token"),
        callback("code=%20"),
        callback("code=%0a"),
        callback("code=%zz"),
        callback("code=%ff"),
        callback("error=denied&error_description=%00"),
        callback("error=denied&error_description=a&error_description=b"),
    ] {
        assert_eq!(classify(&invalid, SCHEME), None);
        assert_settings_accepts(&form, &invalid, false);
    }
}

#[test]
fn plugin_tokens_are_limited_by_decoded_bytes_on_every_path() {
    let form = login().form();
    for field in ["code", "error", "error=denied&error_description"] {
        let full = callback(&format!("{field}={}", "%41".repeat(8192)));
        assert_eq!(classify(&full, SCHEME), Some(Kind::PluginOAuth));
        assert_settings_accepts(&form, &full, true);
        let too_long = full + "a";
        assert_eq!(classify(&too_long, SCHEME), None);
        assert_settings_accepts(&form, &too_long, false);
    }

    let part = "%41".repeat(5000);
    let oversized = callback(&format!("error={part}&error_description={part}"));
    assert_eq!(classify(&oversized, SCHEME), None);
    assert_settings_accepts(&form, &oversized, false);
}

#[test]
fn starts_and_forwarded_returns_match_cloud_flow_and_nonce_bounds() {
    for (id_len, nonce_len, valid) in [
        (15, 16, false),
        (16, 8, true),
        (32, 7, false),
        (32, 16, true),
        (64, 64, true),
        (65, 16, false),
        (32, 65, false),
    ] {
        let flow = "f".repeat(id_len);
        let state = format!("{flow}.{SCHEME}.{}", "n".repeat(nonce_len));
        let url = format!("{SCHEME}://plugin-oauth?state={state}&code=test");
        assert_eq!(classify(&url, SCHEME), valid.then_some(Kind::PluginOAuth));
        let session = Callback::new(&start(&state), SCHEME, &flow);
        assert_eq!(session.is_some(), valid);
        if let Some(session) = session {
            assert_settings_accepts(&session.form(), &url, true);
        }
    }
}

#[test]
fn starts_require_one_matching_app_state_on_a_safe_authorization_url() {
    let url = start(&state());
    assert!(Callback::new(&url, SCHEME, &"f".repeat(32)).is_none());
    assert!(Callback::new(&url, "codevisor", FLOW).is_none());
    for invalid in [
        state().replace(SCHEME, "cloud"),
        state().replace(SCHEME, "local"),
        state().replace(NONCE, "invalid!nonce"),
        state().replace(NONCE, "invalid.nonce"),
        format!("{}.{}", state(), "a".repeat(43)),
    ] {
        assert!(Callback::new(&start(&invalid), SCHEME, FLOW).is_none());
    }
    for invalid in [
        format!("{url}&state={}", state()),
        format!("{url}#fragment"),
        url.as_str().replace("https:", "http:"),
        url.as_str().replace("provider.test", "user@provider.test"),
    ] {
        assert!(Callback::new(&Url::parse(&invalid).unwrap(), SCHEME, FLOW).is_none());
    }
}

#[test]
fn github_setup_accepts_only_its_origin_and_exact_state_shape_then_removes_the_challenge() {
    let challenge = "a".repeat(43);
    let url = format!(
        "https://github.com/apps/example/installations/new?state={}.{challenge}",
        state()
    );
    let start = Url::parse(&url).unwrap();
    let session = Callback::new(&start, SCHEME, FLOW).unwrap();
    let returned = callback("code=test");
    assert!(session.complete(&returned).is_some());
    assert!(
        session
            .complete(&returned.replace(NONCE, &format!("{NONCE}.{challenge}")))
            .is_none()
    );
    for invalid in [
        url.replace("github.com", "other.test"),
        url.replace("github.com", "github.com:8443"),
        url.replace("github.com", "user@github.com"),
        url.replace(NONCE, &"n".repeat(15)),
        url.replace(&challenge, &"a".repeat(42)),
        url.replace(&challenge, &"a".repeat(44)),
        url.replace(&challenge, &"!".repeat(43)),
        format!("{url}.extra"),
    ] {
        assert!(Callback::new(&Url::parse(&invalid).unwrap(), SCHEME, FLOW).is_none());
    }
    let short = "f".repeat(31);
    let wrong_length = Url::parse(&url.replace(FLOW, &short)).unwrap();
    assert!(Callback::new(&wrong_length, SCHEME, &short).is_none());
}
