use hyper::{Method, Request, header};
use subtle::ConstantTimeEq;
use url::{Url, form_urlencoded};

pub(super) const APP_TOKEN: &str = "x-codevisor-app-token";

/// A private WebView origin for one issued launch. A plugin's session token
/// differs from its launch token, and the server validates its scope on every call.
pub(super) struct Access {
    pub host: String,
    pub prefix: String,
    pub launch: Url,
}

impl Access {
    pub fn route<'a, T>(&self, request: &'a Request<T>) -> Option<&'a str> {
        let headers = request.headers();
        let uri = request.uri();
        if headers.get_all(header::HOST).iter().count() != 1
            || headers.get(header::HOST)? != &self.host
            || headers
                .get_all(header::ORIGIN)
                .iter()
                .any(|h| h != &format!("http://{}", self.host))
            || headers.contains_key(header::UPGRADE)
            || headers.contains_key(header::AUTHORIZATION)
            || headers.contains_key(header::PROXY_AUTHORIZATION)
            || uri.scheme().is_some()
            || uri.authority().is_some()
        {
            return None;
        }
        let raw = uri.path_and_query()?.as_str();
        let mount = raw.get(..self.prefix.len())?;
        if !bool::from(self.prefix.as_bytes().ct_eq(mount.as_bytes())) {
            return None;
        }
        let target = &raw[mount.len()..];
        if request.method() == Method::GET && target == &self.launch[url::Position::BeforePath..] {
            return Some(target);
        }
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let (token, action) = if self.launch.path().starts_with("/v1/plugins/apps/") {
            let action = path.strip_prefix(self.launch.path())?.strip_prefix('/')?;
            let mut tokens =
                form_urlencoded::parse(query.as_bytes()).filter(|(name, _)| name == "token");
            let (_, token) = tokens.next()?;
            if tokens.next().is_some() {
                return None;
            }
            (token, action)
        } else {
            let (token, action) = path.strip_prefix("/v1/plugins/panes/")?.split_once('/')?;
            (token.into(), action)
        };
        if token.is_empty()
            || matches!(token.as_ref(), "." | "..")
            || !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return None;
        }
        let allowed = match *request.method() {
            Method::GET => action == "frame" && !headers.contains_key(APP_TOKEN),
            Method::POST => {
                matches!(
                    action,
                    "tools/call" | "tools/list" | "resources/read" | "log" | "model-context"
                ) && headers.get_all(APP_TOKEN).iter().count() == 1
                    && headers.get(APP_TOKEN)?.as_bytes() == token.as_bytes()
                    && headers
                        .get(header::CONTENT_TYPE)?
                        .to_str()
                        .ok()?
                        .split(';')
                        .next()?
                        .trim()
                        .eq_ignore_ascii_case("application/json")
            }
            _ => false,
        };
        allowed.then_some(target)
    }
}
