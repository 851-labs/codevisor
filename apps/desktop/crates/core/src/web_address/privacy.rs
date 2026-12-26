use percent_encoding::percent_decode_str;

pub fn sensitive(text: &str) -> bool {
    inspect(text, |value| {
        plugin_path(value)
            || value.contains("proxy.localhost")
            || value.contains("codevisor.localhost")
            || value.contains("bearer ")
            || value.contains("authorization:")
            || value.contains("codevisor-browser:")
            || value.contains("-----begin ")
            || has_credentials(value)
            || value
                .split(['?', '#', '&', ';', '/', ' ', '\t'])
                .any(|part| match part.split_once('=') {
                    Some((key, value)) => private_key(key) || token(value),
                    None => token(part),
                })
    })
}

pub fn reflects(text: &str, secret: &str) -> bool {
    if text.len() < secret.len() || secret.is_empty() {
        return false;
    }
    if !text.contains('%') {
        return text.contains(secret);
    }
    let secret = secret.to_ascii_lowercase();
    inspect(text, |value| value.contains(&secret))
}

pub fn contains_plugin_path(text: &str) -> bool {
    inspect(text, plugin_path)
}

fn inspect(text: &str, check: impl Fn(&str) -> bool) -> bool {
    let mut value = text.to_ascii_lowercase();
    for _ in 0..4 {
        if check(&value) {
            return true;
        }
        let decoded = percent_decode_str(&value).decode_utf8_lossy();
        if decoded == value {
            return false;
        }
        value = decoded.to_ascii_lowercase();
    }
    true
}

fn plugin_path(text: &str) -> bool {
    text.contains("/v1/plugins/panes/") || text.contains("/v1/plugins/apps/")
}

fn has_credentials(value: &str) -> bool {
    value.split("://").skip(1).any(|after| {
        after
            .split(['/', '?', '#', ' '])
            .next()
            .is_some_and(|host| host.contains('@'))
    })
}

fn token(text: &str) -> bool {
    if text.len() >= 43
        && text.bytes().any(|b| b.is_ascii_digit())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return true;
    }
    [
        "ghp_",
        "gho_",
        "ghs_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "sk-",
        "eyj",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix) && text.len() > 10)
}

pub fn private_key(key: &str) -> bool {
    matches!(
        key,
        "code"
            | "state"
            | "access_token"
            | "id_token"
            | "refresh_token"
            | "oauth_token"
            | "oauth_verifier"
            | "code_verifier"
            | "samlresponse"
            | "session_state"
            | "password"
            | "token"
            | "ott"
            | "api_key"
            | "apikey"
            | "api-key"
            | "key"
            | "auth"
            | "authorization"
            | "signature"
            | "sig"
            | "secret"
            | "session"
            | "jwt"
            | "accesstoken"
            | "refreshtoken"
            | "authtoken"
            | "idtoken"
            | "clientsecret"
            | "sessionid"
            | "session_id"
            | "x-amz-credential"
            | "x-goog-credential"
    ) || ["_token", "-token", "signature", "_secret"]
        .iter()
        .any(|suffix| key.ends_with(suffix))
}
