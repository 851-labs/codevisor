use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Detection {
    auth_type: AuthType,
    suggested_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum AuthType {
    None,
    Bearer,
    Oauth,
}

impl AuthType {
    fn value(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Bearer => "bearer",
            Self::Oauth => "oauth",
        }
    }

    fn apply(&self, mut body: Value) -> Option<Value> {
        if matches!(self, Self::Bearer) {
            return None;
        }
        body["authType"] = json!(self.value());
        Some(body)
    }
}

fn request(url: &str) -> Call {
    Call::Post("/v1/mcps/detect-auth".into(), json!({"url":url.trim()}))
}

pub(super) fn automatic(body: Value, approval: consent::Approval) -> Action {
    request(body["url"].as_str().unwrap_or_default()).then(move |pane, answer: Detection, cx| {
        if let Some(request) = answer.auth_type.apply(body.clone()) {
            create(request, approval.clone()).invoke(pane, cx);
        } else if let Some(form) = &mut pane.form {
            form.select("auth", "bearer");
            form.focus("token");
            pane.message =
                Some("This server requires a bearer token. Enter it to continue.".into());
        }
    })
}

pub(super) fn manual() -> Action {
    Action::new(|pane, cx| {
        let Some(url) = pane.form.as_ref().and_then(|f| f.text("url", cx)) else {
            return;
        };
        if !valid_url(url.trim()) {
            pane.error =
                Some("Enter an HTTP or HTTPS server URL without embedded credentials.".into());
            return;
        }
        request(&url)
            .then(|pane, answer: Detection, cx| {
                if let Some(form) = pane.form.as_mut() {
                    form.select("auth", answer.auth_type.value());
                    if let Some(name) = answer
                        .suggested_name
                        .filter(|s| !s.chars().any(char::is_control))
                    {
                        form.suggest("name", name, cx);
                    }
                    let description = match answer.auth_type {
                        AuthType::None => "No authentication detected.",
                        AuthType::Oauth => "OAuth detected.",
                        AuthType::Bearer => {
                            form.focus("token");
                            "Bearer token authentication detected."
                        }
                    };
                    pane.message = Some(description.into());
                }
            })
            .invoke(pane, cx);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_creation_waits_for_a_required_token_and_preserves_other_fields() {
        let body =
            json!({"url":"https://example.test", "name":"Test", "headers":{"X-Mode":"test"}});
        assert!(AuthType::Bearer.apply(body.clone()).is_none());
        for detected in ["none", "oauth"] {
            let answer: Detection = serde_json::from_value(json!({"authType":detected})).unwrap();
            let mut expected = body.clone();
            expected["authType"] = json!(detected);
            assert_eq!(answer.auth_type.apply(body.clone()), Some(expected));
        }
    }
}
