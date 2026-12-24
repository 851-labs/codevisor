pub(super) mod command;
mod detection;
mod review;

use super::*;
use anyhow::{Context as _, ensure};
use consent::Grant;
use std::collections::BTreeSet;

pub(super) fn editor(server: Option<Server>) -> Action {
    Action::with_client(move |pane, client, cx| {
        let callback = if client.is_remote() {
            "Register the Codevisor callback on the machine that runs this plugin.".into()
        } else {
            format!(
                "If you supply a client ID, register the callback on every machine. This machine uses\n{}/v1/mcps/oauth/callback",
                client.base_url().trim_end_matches('/')
            )
        };
        pane.edit(form(server.clone(), callback), cx);
    })
}

fn form(server: Option<Server>, callback: String) -> Form {
    let previous = server.clone();
    let (title, submit) = if server.is_some() {
        ("Edit MCP Server", "Save")
    } else {
        ("Add MCP", "Add")
    };
    let mut form = Form::new(title, submit, move |values| {
        let http = previous.as_ref().map_or_else(
            || values.text("transport") == "http",
            |s| s.transport == "http",
        );
        let body = payload(previous.as_ref(), http, values)?;
        review::action(previous.as_ref(), body)
    })
    .require_complete()
    .extra("Plugin Terms", Action::link(TERMS));
    let server = server.as_ref();
    if server.is_none() {
        form = form.field(
            Field::new("transport", "Transport")
                .choice(vec![
                    ("http".into(), "HTTP".into()),
                    ("stdio".into(), "Local command".into()),
                ])
                .initial("http"),
        );
    }
    let http = server.is_none_or(|s| s.transport == "http");
    let stdio = server.is_none_or(|s| s.transport == "stdio");
    if http {
        let url = server.and_then(|s| s.url.clone()).unwrap_or_default();
        let mask = url.contains(['?', '@', '#']);
        let mut field = Field::new("url", "Server URL")
            .required()
            .hint("https://…")
            .initial(url);
        if mask {
            field = field.secret();
        }
        form = form.field(for_transport(field, server, true));
    }
    if stdio {
        let mut field = Field::new("command", "Command")
            .required()
            .hint("program --option 'two words'")
            .help("Use single quotes around paths with spaces. Put credentials in environment variables.");
        if let Some(s) = server
            && let Some(program) = &s.command
        {
            field = field.initial(command::format(program, &s.args));
            if !s.args.is_empty() {
                field = field.secret();
            }
        }
        form = form.field(for_transport(field, server, false));
    }
    form = form.field(
        Field::new("name", "Name")
            .initial(server.map(|s| s.name.clone()).unwrap_or_default())
            .required(),
    );
    if http {
        form = http_fields(form, server, callback);
    }
    if let Some(s) = server {
        let names = if http {
            &s.header_names
        } else {
            &s.environment_names
        };
        for (i, name) in names.iter().enumerate() {
            form = form
                .field(
                    Field::new(format!("replace-{i}"), name.clone())
                        .secret()
                        .hint("Leave blank to keep the saved value"),
                )
                .field(Field::new(format!("remove-{i}"), format!("Remove {name}")).toggle(false));
        }
    } else {
        form = form.field(Field::new("enabled", "Enabled").toggle(true));
    }
    if http {
        form = form.field(add_pair(server, true));
    }
    if stdio {
        form = form.field(add_pair(server, false));
    }
    form
}

fn create(body: Value, approval: consent::Approval) -> Action {
    approval.before(installed(
        Call::Post("/v1/mcps".into(), body),
        Setup::Automatic,
    ))
}

fn for_transport(field: Field, server: Option<&Server>, http: bool) -> Field {
    if server.is_some() {
        field
    } else {
        field.when("transport", if http { "http" } else { "stdio" }, true)
    }
}

fn add_pair(server: Option<&Server>, http: bool) -> Field {
    let (key, title, button, hint) = if http {
        ("headers", "HTTP Headers", "Add Header", "Header name")
    } else {
        (
            "env",
            "Environment Variables",
            "Add Variable",
            "Variable name",
        )
    };
    let fixed = server.is_some();
    let add = Action::new(move |pane, _| {
        if let Some(form) = &mut pane.form {
            let i = form.fields.len();
            let scoped = |field: Field| {
                if fixed {
                    field
                } else {
                    for_transport(field, None, http)
                }
            };
            form.append(scoped(Field::new(format!("key-{i}"), hint)));
            form.fields
                .push(scoped(Field::new(format!("value-{i}"), "Value").secret()));
            pane.scroll.scroll_to_bottom();
        }
    });
    for_transport(Field::new(key, title).button(button, add), server, http)
}

fn http_fields(form: Form, server: Option<&Server>, callback: String) -> Form {
    let mut options = vec![
        ("none".into(), "None".into()),
        ("bearer".into(), "Bearer token".into()),
        ("oauth".into(), "OAuth".into()),
    ];
    if server.is_none() {
        options.insert(0, ("auto".into(), "Automatic".into()));
    }
    let auth = server.map_or("auto", |s| s.auth_type.as_str());
    let mut bearer = Field::new("token", "Bearer token")
        .secret()
        .when("auth", "bearer", true);
    if auth == "bearer" {
        bearer = bearer.hint("Leave blank to keep the saved token");
    } else {
        bearer = bearer.required();
    }
    form.field(for_transport(
        Field::new("auth", "Authorization")
            .choice(options)
            .initial(auth),
        server,
        true,
    ))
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
    .field(
        Field::new("client", "OAuth client ID")
            .help(callback)
            .when("auth", "oauth", true),
    )
    .field(
        Field::new("secret", "OAuth client secret")
            .secret()
            .hint(if server.is_some() {
                "Leave blank to keep the saved secret"
            } else {
                "Optional"
            })
            .when("auth", "oauth", true),
    )
    .field(for_transport(
        Field::new("detect", "Authentication")
            .help("Contacts the server at the URL above without sending the configured headers or bearer token.")
            .button("Detect Authentication", detection::manual()),
        server,
        true,
    ))
}

fn valid_url(url: &str) -> bool {
    !url.chars().any(char::is_control)
        && url::Url::parse(url).is_ok_and(|u| {
            matches!(u.scheme(), "https" | "http")
                && u.has_host()
                && u.password().is_none()
                && u.username().is_empty()
                && u.fragment().is_none()
        })
}

pub(super) fn program(command: &str) -> &str {
    command
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
}

pub(super) fn command_summary(executable: &str, argument_count: usize) -> String {
    let arguments = match argument_count {
        0 => String::new(),
        1 => " with 1 argument".into(),
        n => format!(" with {n} arguments"),
    };
    format!("Runs “{executable}”{arguments} on the connected machine.")
}

pub(super) fn origin(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    (matches!(parsed.scheme(), "https" | "http") && parsed.has_host())
        .then(|| parsed.origin().ascii_serialization())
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
        let saved_bearer = server.is_some_and(|s| s.auth_type == "bearer");
        if auth == "bearer" {
            if let Some(token) = v.optional("token") {
                body["bearerToken"] = json!(token);
            } else {
                ensure!(saved_bearer, "Enter a bearer token.");
            }
        } else if saved_bearer {
            body["bearerToken"] = json!("");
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
        let (command, args) = command::parse(v.raw("command"))?;
        body["command"] = json!(command);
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
            validate_pair(name, value, http)?;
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
        validate_pair(name, value, http)?;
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

fn validate_pair(name: &str, value: &str, http: bool) -> Result<()> {
    if http {
        ensure!(
            reqwest::header::HeaderName::from_bytes(name.as_bytes()).is_ok(),
            "Check the header name."
        );
        ensure!(
            reqwest::header::HeaderValue::from_bytes(value.as_bytes()).is_ok(),
            "Enter a single line for each header value."
        );
    } else {
        ensure!(
            !name.contains('=') && !name.chars().any(|ch| ch.is_whitespace() || ch.is_control()),
            "Check the environment variable name."
        );
        ensure!(
            !value.contains('\0'),
            "Check the environment variable value."
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests;
