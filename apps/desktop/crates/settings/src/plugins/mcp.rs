use super::*;
use anyhow::{Context as _, ensure};
use std::collections::BTreeSet;

pub(super) fn editor(server: Option<Server>, http: bool) -> Action {
    Action::edit(move || form(server.clone(), http))
}

fn form(server: Option<Server>, http: bool) -> Form {
    let previous = server.clone();
    let title = if server.is_some() {
        "Edit MCP Server"
    } else if http {
        "Add HTTP Server"
    } else {
        "Add Command Server"
    };
    let submit = if server.is_some() {
        "Save"
    } else {
        "Add Server"
    };
    let mut form = Form::new(title, submit, move |values| {
        let body = payload(previous.as_ref(), http, values)?;
        let call = match &previous {
            Some(server) => Call::Patch(server.path(), body),
            None => Call::Post("/v1/mcps".into(), body),
        };
        let warning = if http {
            "This server can receive data from your chats and tools."
        } else {
            "This command runs on your machine with access to local files."
        };
        Ok(installed(call).confirm(
            format!("Trust “{}”?", values.text("name")),
            format!("{warning} Continue only if you trust its source."),
            submit,
        ))
    })
    .field(
        Field::new("name", "Name")
            .initial(server.as_ref().map(|s| s.name.clone()).unwrap_or_default())
            .required(),
    );
    let names = if http {
        form = http_fields(form, server.as_ref());
        server.as_ref().map(|s| s.header_names.as_slice())
    } else {
        let command = server
            .as_ref()
            .and_then(|s| s.command.clone())
            .unwrap_or_default();
        let args = server
            .as_ref()
            .map(|s| serde_json::to_string(&s.args).unwrap_or_default())
            .unwrap_or_default();
        form=form.field(Field::new("command","Command").required().initial(command))
            .field(Field::new("args","Arguments").initial(args).secret().hint("[\"--flag\", \"value\"]").help("Enter arguments as a JSON array. Use environment variables for credentials."));
        server.as_ref().map(|s| s.environment_names.as_slice())
    };
    for (i, name) in names.unwrap_or_default().iter().enumerate() {
        form = form
            .field(
                Field::new(format!("replace-{i}"), name.clone())
                    .secret()
                    .hint("Leave blank to keep the saved value"),
            )
            .field(Field::new(format!("remove-{i}"), format!("Remove {name}")).toggle(false));
    }
    let label = if http {
        "Add Header"
    } else {
        "Add Environment Variable"
    };
    form = form.extra(
        label,
        Action::new(move |pane, _| {
            if let Some(form) = &mut pane.form {
                let i = form.fields.len();
                form.fields.push(Field::new(
                    format!("key-{i}"),
                    if http { "Header name" } else { "Variable name" },
                ));
                form.fields
                    .push(Field::new(format!("value-{i}"), "Value").secret());
            }
        }),
    );
    if server.is_none() {
        form = form.field(Field::new("enabled", "Enabled").toggle(true));
    }
    form
}

fn http_fields(form: Form, server: Option<&Server>) -> Form {
    let mut options = vec![
        ("none".into(), "None".into()),
        ("bearer".into(), "Bearer token".into()),
        ("oauth".into(), "OAuth".into()),
    ];
    if server.is_none() {
        options.insert(0, ("auto".into(), "Automatic".into()));
    }
    let auth = server.map_or("auto", |s| s.auth_type.as_str());
    let url = server.and_then(|s| s.url.clone()).unwrap_or_default();
    let mask_url = url.contains(['?', '@', '#']);
    let mut location = Field::new("url", "Server URL")
        .initial(url)
        .required()
        .hint("https://…");
    if mask_url {
        location = location.secret();
    }
    let mut bearer = Field::new("token", "Bearer token")
        .secret()
        .when("auth", "bearer", true);
    if auth == "bearer" {
        bearer = bearer.hint("Leave blank to keep the saved token");
    } else {
        bearer = bearer.required();
    }
    form.field(location)
        .field(
            Field::new("auth", "Authentication")
                .choice(options)
                .initial(auth),
        )
        .field(bearer)
        .field(
            Field::new("scope", "OAuth scope")
                .initial(
                    server
                        .and_then(|s| s.oauth_scope.clone())
                        .unwrap_or_default(),
                )
                .when("auth", "oauth", true),
        )
        .field(Field::new("client", "OAuth client ID").when("auth", "oauth", true))
        .field(
            Field::new("secret", "OAuth client secret")
                .secret()
                .when("auth", "oauth", true),
        )
        .extra("Detect Authentication", detect())
}

fn detect() -> Action {
    Action::new(|pane, cx| {
        let Some(url) = pane.form.as_ref().and_then(|f| f.text("url", cx)) else {
            return;
        };
        if !valid_url(url.trim()) {
            pane.error =
                Some("Enter an HTTP or HTTPS server URL without embedded credentials.".into());
            return;
        }
        let request = Call::Post("/v1/mcps/detect-auth".into(), json!({"url":url.trim()})).then(
            |pane, answer: Value, _| {
                if let Some(kind) = answer["authType"].as_str()
                    && let Some(form) = pane.form.as_mut()
                {
                    form.select("auth", kind);
                    pane.message = Some(format!("Detected authentication · {kind}"));
                }
            },
        );
        request.invoke(pane, cx);
    })
}

fn valid_url(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| {
        matches!(u.scheme(), "https" | "http")
            && u.has_host()
            && u.password().is_none()
            && u.username().is_empty()
            && u.fragment().is_none()
    })
}

fn payload(server: Option<&Server>, http: bool, v: &Values) -> Result<Value> {
    let mut body = json!({"name":v.text("name")});
    if server.is_none() {
        body["transport"] = json!(if http { "http" } else { "stdio" });
        body["enabled"] = json!(v.checked("enabled"));
    }
    let names = if http {
        ensure!(
            valid_url(v.text("url")),
            "Enter an HTTP or HTTPS server URL without embedded credentials."
        );
        body["url"] = json!(v.text("url"));
        let auth = v.text("auth");
        if auth != "auto" {
            body["authType"] = json!(auth);
        }
        if auth == "bearer"
            && let Some(token) = v.optional("token")
        {
            body["bearerToken"] = json!(token);
        }
        if auth == "oauth" {
            for (field, key) in [
                ("client", "oauthClientId"),
                ("secret", "oauthClientSecret"),
                ("scope", "oauthScope"),
            ] {
                if let Some(value) = v.optional(field) {
                    body[key] = json!(value);
                }
            }
            if server.and_then(|s| s.oauth_scope.as_ref()).is_some() && v.text("scope").is_empty() {
                body["oauthScope"] = json!("");
            }
        }
        server.map(|s| s.header_names.as_slice())
    } else {
        body["command"] = json!(v.text("command"));
        let args: Vec<String> = serde_json::from_str(v.optional("args").unwrap_or("[]"))
            .context("Enter arguments as a JSON array of strings.")?;
        body["args"] = json!(args);
        if server.is_none() {
            body["authType"] = json!("none");
        }
        server.map(|s| s.environment_names.as_slice())
    };
    pairs(&mut body, v, http, names.unwrap_or_default())?;
    Ok(body)
}

fn pairs(body: &mut Value, v: &Values, http: bool, existing: &[String]) -> Result<()> {
    let mut edits = json!({});
    let mut remove = vec![];
    let identity = |name: &str| {
        if http {
            name.to_ascii_lowercase()
        } else {
            name.to_owned()
        }
    };
    let mut used: BTreeSet<_> = existing.iter().map(|name| identity(name)).collect();
    for (i, name) in existing.iter().enumerate() {
        let value = v.raw(&format!("replace-{i}"));
        if v.checked(&format!("remove-{i}")) {
            ensure!(
                value.is_empty(),
                "Choose either replace or remove for each saved value."
            );
            remove.push(name);
        } else if !value.is_empty() {
            edits[name] = json!(value);
        }
    }
    for key in v.0.keys() {
        let Some(i) = key.strip_prefix("key-") else {
            continue;
        };
        let name = v.text(key);
        let value = v.raw(&format!("value-{i}"));
        if name.is_empty() && value.is_empty() {
            continue;
        }
        ensure!(
            !name.is_empty() && !value.is_empty(),
            "Enter both a name and a value."
        );
        ensure!(
            !name.contains([' ', '=', '\r', '\n', '\0']) && (!http || !name.contains(':')),
            "Check the header or variable name."
        );
        ensure!(used.insert(identity(name)), "A name was entered twice.");
        edits[name] = json!(value);
    }
    if edits != json!({}) {
        body[if http { "headers" } else { "env" }] = edits;
    }
    if !remove.is_empty() {
        body[if http { "removeHeaders" } else { "removeEnv" }] = json!(remove);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn values(items: &[(&str, &str)]) -> Values {
        Values(
            items
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        )
    }
    #[test]
    fn unchanged_secrets_are_omitted_and_removal_is_explicit() {
        let mut body = json!({});
        let input = values(&[
            ("replace-0", ""),
            ("replace-1", "new"),
            ("remove-2", "true"),
        ]);
        pairs(
            &mut body,
            &input,
            true,
            &["A".into(), "B".into(), "C".into()],
        )
        .unwrap();
        assert_eq!(body, json!({"headers":{"B":"new"},"removeHeaders":["C"]}));
    }
    #[test]
    fn headers_are_case_insensitive_and_conflicting_secret_edits_are_rejected() {
        let input = values(&[("key-1", "TOKEN"), ("value-1", "new")]);
        assert!(pairs(&mut json!({}), &input, true, &["token".into()]).is_err());
        assert!(pairs(&mut json!({}), &input, false, &["token".into()]).is_ok());
        let input = values(&[("replace-0", "new"), ("remove-0", "true")]);
        assert!(pairs(&mut json!({}), &input, false, &["key".into()]).is_err());
    }
    #[test]
    fn automatic_auth_and_stdio_have_disjoint_payloads() {
        let input = values(&[
            ("name", "Tool"),
            ("enabled", "true"),
            ("auth", "auto"),
            ("url", "https://example.com/mcp"),
            ("token", "unused"),
            ("command", "tool"),
            ("args", r#"["two words"]"#),
        ]);
        assert_eq!(
            payload(None, true, &input).unwrap(),
            json!({"name":"Tool","enabled":true,"transport":"http","url":"https://example.com/mcp"})
        );
        assert_eq!(
            payload(None, false, &input).unwrap(),
            json!({"name":"Tool","enabled":true,"transport":"stdio","command":"tool","args":["two words"],"authType":"none"})
        );
    }
}
