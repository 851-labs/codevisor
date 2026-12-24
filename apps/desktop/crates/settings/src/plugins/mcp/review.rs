use super::*;
use std::sync::Arc;
use url::Url;

pub(super) struct Review {
    pub detail: String,
    pub grant: Option<Grant>,
}

pub(super) fn action(previous: Option<&Server>, body: Value) -> Result<Action> {
    let review = Review::new(previous, &body)?;
    let name = body["name"].as_str().context("Enter a name.")?;
    let trust = format!("Trust “{name}”?");
    if let Some(server) = previous {
        let title = format!("Save changes to “{name}”?");
        let save = installed(review.patch(server, body), Setup::Automatic);
        let expected = Arc::new(server.clone());
        let Review { detail, grant } = review;
        return Ok(match grant {
            Some(grant) => grant.review(trust, detail, "Trust and Save", move |approval| {
                when_current(expected.clone(), approval.before(save.clone()))
            }),
            None => when_current(expected, save).review(title, detail, "Save"),
        });
    }

    let Review { detail, grant } = review;
    let grant = grant.context("Check the plugin location.")?;
    Ok(
        grant.review(trust, detail, "Trust and Add", move |approval| {
            if body["transport"] == "http" && body.get("authType").is_none() {
                detection::automatic(body.clone(), approval)
            } else {
                create(body.clone(), approval)
            }
        }),
    )
}

fn when_current(expected: Arc<Server>, save: Action) -> Action {
    Call::Get("/v1/mcps".into()).then(move |pane, servers: Vec<Server>, cx| {
        if servers.iter().any(|s| current(&expected, s)) {
            return save.invoke(pane, cx);
        }
        pane.dismiss(cx);
        pane.reload(cx);
        pane.message =
            Some("The MCP server changed. Review its settings before saving again.".into());
    })
}

pub(super) fn current(expected: &Server, server: &Server) -> bool {
    server.can_edit
        && !server.builtin()
        && server.catalog_id.is_none()
        && expected.id == server.id
        && expected.name == server.name
        && expected.transport == server.transport
        && expected.url == server.url
        && expected.command == server.command
        && expected.args == server.args
        && expected.auth_type == server.auth_type
        && expected.oauth_scope == server.oauth_scope
        && expected.header_names == server.header_names
        && expected.environment_names == server.environment_names
}

impl Review {
    pub(super) fn patch(&self, server: &Server, mut body: Value) -> Call {
        if let Some(fields) = body.as_object_mut() {
            if fields.get("url").and_then(Value::as_str) == server.url.as_deref() {
                fields.remove("url");
            }
            if self.grant.is_none() {
                fields.remove("command");
                fields.remove("args");
            }
        }
        Call::Patch(server.path(), body)
    }

    pub fn new(previous: Option<&Server>, body: &Value) -> Result<Self> {
        let name = body["name"].as_str().context("Enter a name.")?;
        let mut lines = Vec::new();
        let grant = if let Some(url) = body["url"].as_str() {
            http(previous, name, url, body, &mut lines)?
        } else {
            command(previous, name, body, &mut lines)?
        };

        for (key, removed, label, title) in [
            (
                "headers",
                "removeHeaders",
                "HTTP header",
                "Remove saved headers",
            ),
            (
                "env",
                "removeEnv",
                "environment variable",
                "Remove saved variables",
            ),
        ] {
            if let Some(edits) = body[key].as_object().filter(|edits| !edits.is_empty()) {
                let plural = if edits.len() == 1 { "" } else { "s" };
                lines.push(format!("Save {} {label}{plural}.", edits.len()));
            }
            if let Some(names) = body[removed].as_array() {
                let names = names.iter().filter_map(Value::as_str).collect::<Vec<_>>();
                lines.push(format!("{title} · {}", names.join(", ")));
            }
        }
        if grant.is_some() {
            lines.push("The server’s tools can only be listed after connecting.".into());
            lines.push(format!(
                "{CONSENT} By continuing, you agree to the Plugin Terms."
            ));
        }
        Ok(Self {
            detail: lines.join("\n\n"),
            grant,
        })
    }
}

fn http(
    previous: Option<&Server>,
    name: &str,
    url: &str,
    body: &Value,
    lines: &mut Vec<String>,
) -> Result<Option<Grant>> {
    let parsed = Url::parse(url)?;
    let host = parsed.host_str().context("Enter a server URL.")?;
    let target = parsed.origin().ascii_serialization();
    let auth = match body["authType"].as_str() {
        Some("oauth") => "Authorization uses OAuth.",
        Some("bearer") => "Authorization uses a bearer token.",
        Some("none") => "No built-in authorization is selected.",
        _ => "Codevisor will check which authorization this server requires.",
    };
    lines.push(format!(
        "{target} can receive data from your chats and tools. {auth}"
    ));
    if previous.is_some_and(|s| s.url.as_deref() != Some(url)) {
        lines.push("The server URL changed. The new destination may receive saved headers and authorization credentials.".into());
    }
    if body["bearerToken"] == "" {
        lines.push("Changing authorization removes the saved bearer token.".into());
    }
    if previous.is_some_and(|s| s.auth_type == "oauth") && body["authType"] != "oauth" {
        lines.push("Changing authorization does not revoke the previous OAuth grant. Sign out first if you want to revoke it.".into());
    }

    let prior = previous.and_then(|s| Url::parse(s.url.as_deref()?).ok());
    Ok((prior.as_ref().and_then(Url::host_str) != Some(host))
        .then(|| Grant::Custom(consent::Receipt::http(name, host))))
}

fn command(
    previous: Option<&Server>,
    name: &str,
    body: &Value,
    lines: &mut Vec<String>,
) -> Result<Option<Grant>> {
    let command = body["command"]
        .as_str()
        .context("Enter a command to run.")?;
    let args = Vec::<String>::deserialize(&body["args"])?;
    let executable = program(command);
    ensure!(!executable.is_empty(), "Enter a program to run.");
    lines.push(format!(
        "{} It can access local files and configured environment variables.",
        command_summary(executable, args.len())
    ));
    if let Some(server) = previous {
        if server.command.as_deref() == Some(command) && server.args == args {
            return Ok(None);
        }
        lines.push("The command or its arguments changed. The new command can read saved environment variables.".into());
    }
    Ok(Some(Grant::Custom(consent::Receipt::command(
        name, command, &args,
    )?)))
}
