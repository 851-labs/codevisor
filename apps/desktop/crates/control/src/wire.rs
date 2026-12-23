use crate::{
    ClientContext, Command, LayoutAction, LayoutRequest, NavigationRequest, PageRequest,
    WindowRequest,
};
use serde::{Deserialize, Serialize};

pub(crate) struct Incoming {
    pub request_id: String,
    pub command: Result<Command, &'static str>,
}

/// As in Swift, unreadable headers end the connection. A readable request ID
/// lets us refuse an invalid payload without losing other in-flight commands.
pub(crate) fn decode(data: &[u8]) -> serde_json::Result<Incoming> {
    if let Ok(packet) = serde_json::from_slice::<Packet>(data) {
        return Ok(Incoming {
            request_id: packet.request_id,
            command: packet.body.command(),
        });
    }

    let Header { request_id, method } = serde_json::from_slice(data)?;
    let error = match method.as_str() {
        "context" => "Invalid context request",
        "navigate" => "Invalid navigate request",
        "page" => "Invalid page request",
        "layout" => "Invalid layout request",
        "window" => "Invalid window request",
        _ => "Unknown client command",
    };
    Ok(Incoming {
        request_id,
        command: Err(error),
    })
}

#[cfg(target_os = "macos")]
pub(crate) fn hello(
    name: &str,
    runs_on: Option<&crate::HostMachine>,
) -> serde_json::Result<Vec<u8>> {
    #[derive(Serialize)]
    #[serde(tag = "type", rename = "hello", rename_all = "camelCase")]
    struct Hello<'a> {
        name: &'a str,
        platform: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        runs_on: Option<&'a crate::HostMachine>,
    }
    serde_json::to_vec(&Hello {
        name,
        platform: std::env::consts::OS,
        runs_on,
    })
}

pub(crate) fn response(
    request_id: &str,
    result: Result<&ClientContext, &str>,
) -> serde_json::Result<Vec<u8>> {
    #[derive(Serialize)]
    #[serde(tag = "type", rename = "response", rename_all = "camelCase")]
    struct Response<'a> {
        request_id: &'a str,
        #[serde(flatten)]
        outcome: Outcome<'a>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "lowercase")]
    enum Outcome<'a> {
        Context(&'a ClientContext),
        Error(&'a str),
    }

    let outcome = match result {
        Ok(context) if valid_context(context) => Outcome::Context(context),
        Ok(_) => Outcome::Error("Invalid client context"),
        Err(reason) => Outcome::Error(reason),
    };
    serde_json::to_vec(&Response {
        request_id,
        outcome,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    request_id: String,
    method: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Packet {
    request_id: String,
    #[serde(flatten)]
    body: Body,
}

#[derive(Deserialize)]
#[serde(tag = "method", rename_all = "lowercase", deny_unknown_fields)]
enum Body {
    Context {},
    Navigate {
        #[serde(default, deserialize_with = "crate::command::object")]
        navigation: Option<NavigationRequest>,
    },
    Page {
        #[serde(default, deserialize_with = "crate::command::object")]
        page: Option<PageRequest>,
    },
    Layout {
        #[serde(default, deserialize_with = "crate::command::object")]
        layout: Option<LayoutRequest>,
    },
    Window {
        #[serde(default, deserialize_with = "crate::command::object")]
        window: Option<WindowRequest>,
    },
}

impl Body {
    fn command(self) -> Result<Command, &'static str> {
        match self {
            Self::Context {} => Ok(Command::Context),
            Self::Navigate { navigation } => Ok(Command::Navigate(
                navigation.ok_or("Missing navigation request")?,
            )),
            Self::Page { page } => Ok(Command::Page(page.ok_or("Missing page request")?)),
            Self::Layout { layout } => {
                let request = layout.ok_or("Missing layout request")?;
                validate_layout(&request.action)?;
                Ok(Command::Layout(request))
            }
            Self::Window { window } => {
                let request = window.ok_or("Missing window request")?;
                if let WindowRequest::Frame { width, height, .. } = request
                    && (width <= 0.0 || height <= 0.0)
                {
                    return Err("A finite frame with positive dimensions is required");
                }
                Ok(Command::Window(request))
            }
        }
    }
}

fn validate_layout(action: &LayoutAction) -> Result<(), &'static str> {
    let LayoutAction::Resize {
        branch_path,
        fractions,
        expected_children,
        ..
    } = action
    else {
        return Ok(());
    };
    if !valid_path(branch_path) {
        return Err("Invalid layout request");
    }
    if fractions.len() != expected_children.len()
        || !positive_fractions(fractions)
        || (fractions.iter().sum::<f64>() - 1.0).abs() >= 0.000001
    {
        return Err("Fractions must be positive and sum to 1");
    }
    Ok(())
}

// The broker disconnects the entire window for a malformed response. In
// particular serde_json would silently turn non-finite coordinates into null.
fn valid_context(context: &ClientContext) -> bool {
    if let Some(window) = &context.window
        && ![window.x, window.y, window.width, window.height]
            .into_iter()
            .all(f64::is_finite)
    {
        return false;
    }
    context
        .workspaces
        .iter()
        .flat_map(|workspace| &workspace.tabs)
        .filter_map(|tab| tab.splits.as_ref())
        .flatten()
        .all(|split| valid_path(&split.branch_path) && positive_fractions(&split.fractions))
}

fn valid_path(path: &[usize]) -> bool {
    const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
    path.iter().all(|&index| index as u64 <= MAX_SAFE_INTEGER)
}

fn positive_fractions(fractions: &[f64]) -> bool {
    fractions.iter().all(|f| f.is_finite() && *f > 0.0)
}
