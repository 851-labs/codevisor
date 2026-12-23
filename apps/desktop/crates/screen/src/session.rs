use std::{fmt, sync::Arc, time::Duration};

use anyhow::{Context, Result, anyhow, bail};
use desktop_core::ServerError;
use gpui::RenderImage;
use serde_json::Value;
use tokio::{
    sync::{mpsc, watch},
    time::{self, Instant},
};

use crate::{
    api::{Display, Host, Info, Reply, Unavailable},
    clipboard::ClipboardAction,
    input::Input,
    native,
    simulator::DeviceState,
    vnc,
};

pub enum Command {
    Control(bool),
    Input(Input),
    Simulator(Value),
    Switch(String),
    Resize(Option<(u16, u16)>),
    Scale(u8),
    Clipboard(ClipboardAction),
}

#[derive(Clone, Default, PartialEq, Eq)]
pub enum Access {
    #[default]
    Viewing,
    Requesting,
    Granted,
    Denied(String),
}

#[derive(Clone, Default)]
pub enum Phase {
    #[default]
    Connecting,
    Reconnecting,
    Live,
    Failed(Failure),
}

#[derive(Clone, Debug)]
pub struct Failure {
    pub message: String,
    pub action: Option<&'static str>,
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Failure {}

#[derive(Default, Clone)]
pub struct Snapshot {
    pub phase: Phase,
    pub name: String,
    pub step: &'static str,
    pub slow: bool,
    pub provider: &'static str,
    pub displays: Arc<[Display]>,
    pub unavailable: Arc<[Unavailable]>,
    pub selected: Option<String>,
    pub switching: Option<String>,
    pub notice: Option<String>,
    pub access: Access,
    pub resizable: bool,
    pub device: DeviceState,
    pub picture: Option<Arc<Picture>>,
    pub details: String,
    pub clipboard: Option<Arc<String>>,
    pub clipboard_busy: bool,
}

impl Snapshot {
    pub fn display(&self) -> Option<&Display> {
        self.displays
            .iter()
            .find(|d| Some(&d.id) == self.selected.as_ref())
    }

    pub fn live(&self) -> bool {
        matches!(self.phase, Phase::Live)
    }

    pub fn ended(&mut self, error: Failure) {
        self.phase = Phase::Failed(error);
        self.picture = None;
        self.access = Access::Viewing;
        self.clipboard = None;
        self.switching = None;
    }
}

/// The immutable stripes are shared across partially updated v2 frames. RFB supplies a single stripe.
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub turns: u8,
    pub stripes: Vec<Arc<RenderImage>>,
}

impl Picture {
    pub fn single(image: image::RgbaImage) -> Self {
        Self {
            width: image.width(),
            height: image.height(),
            turns: 0,
            stripes: vec![render_image(image)],
        }
    }
}

pub fn render_image(bgra: image::RgbaImage) -> Arc<RenderImage> {
    Arc::new(RenderImage::new([image::Frame::new(bgra)]))
}

pub type Updates = watch::Sender<Snapshot>;
pub type InputQueue = mpsc::Receiver<Command>;
pub type Pictures = watch::Sender<Option<Arc<Picture>>>;

const FIRST_FRAME: Duration = Duration::from_secs(10);
const STABLE: Duration = Duration::from_secs(30);
const RETRIES: [u64; 5] = [0, 1, 2, 4, 8];

pub async fn run(
    host: Host,
    preferred: Option<String>,
    open: bool,
    mut commands: InputQueue,
    updates: Updates,
) {
    let mut tries = 0;
    let mut opened = open;
    loop {
        let started = Instant::now();
        let display = updates
            .borrow()
            .selected
            .clone()
            .or_else(|| preferred.clone());
        while commands.try_recv().is_ok() {}
        updates.send_modify(|view| {
            *view = Snapshot {
                phase: if tries == 0 {
                    Phase::Connecting
                } else {
                    Phase::Reconnecting
                },
                name: view.name.clone(),
                selected: display.clone(),
                step: "Reaching the host…",
                ..Snapshot::default()
            };
        });
        let result = tokio::select! {
            biased;
            _ = updates.closed() => return,
            done = attempt(&host, display, opened, &mut commands, &updates) => done,
        };
        opened = false;
        let Err(error) = result else { return };
        if let Some(failure) = terminal_failure(&error) {
            updates.send_modify(|s| s.ended(failure));
            return;
        }
        if started.elapsed() >= STABLE && updates.borrow().live() {
            tries = 0;
        }
        let Some(&seconds) = RETRIES.get(tries) else {
            updates.send_modify(|s| {
                s.ended(Failure {
                    message: error.to_string(),
                    action: Some("Retry"),
                })
            });
            return;
        };
        tries += 1;
        updates.send_modify(|s| {
            s.phase = Phase::Reconnecting;
            s.access = Access::Viewing;
            s.picture = None;
            s.notice = Some(error.to_string());
        });
        tokio::select! {
            _ = updates.closed() => return,
            _ = time::sleep(Duration::from_secs(seconds)) => {}
        }
    }
}

// Only this loop publishes frames, so a late decode from a cancelled attempt can never
// replace the new desktop. A watch channel holds at most one unpresented picture.
async fn attempt(
    host: &Host,
    preferred: Option<String>,
    open: bool,
    commands: &mut InputQueue,
    updates: &Updates,
) -> Result<()> {
    let (pictures, mut frames) = watch::channel(None);
    let stream = connect(host, preferred, open, commands, updates, pictures);
    tokio::pin!(stream);
    let start = Instant::now();
    let mut waiting = true;
    let mut slow = false;
    loop {
        tokio::select! {
            result = &mut stream => return result,
            _ = time::sleep_until(start+FIRST_FRAME), if waiting => bail!("{} No response from the host.",updates.borrow().step),
            _ = time::sleep_until(start+Duration::from_secs(4)), if waiting && !slow => {
                slow = true;
                updates.send_modify(|s| s.slow = true);
            }
            changed = frames.changed() => {
                if changed.is_err() { return stream.await; }
                waiting = false;
                let picture = frames.borrow_and_update().clone();
                updates.send_modify(|s| {
                    s.picture = picture;
                    s.phase = Phase::Live;
                });
            }
        }
    }
}

async fn connect(
    host: &Host,
    preferred: Option<String>,
    open: bool,
    commands: &mut InputQueue,
    updates: &Updates,
    pictures: Pictures,
) -> Result<()> {
    if host.target.is_none() {
        let info: Info = host
            .client
            .get("/v1/info")
            .await
            .context("Couldn’t reach Codevisor Server.")?;
        updates.send_modify(|s| s.name.clone_from(&info.name));
        if !host.client.is_remote() && info.is_local_mac(host.client.base_url()) {
            return Err(Failure {
                message: "Codevisor doesn't show the desktop of the Mac it's running on.".into(),
                action: None,
            }
            .into());
        }
        if !info.features.iter().any(|f| f == "screen-sharing-v1") {
            return Err(Failure {
                message: format!("{} has no desktop to share.", info.name),
                action: Some("Retry"),
            }
            .into());
        }
    }
    let mut reply = host.capabilities().await?;
    if !matches!(reply.status.as_str(), "available" | "busy") {
        return Err(refusal(&reply));
    }
    let is_vnc = reply.provider.as_deref() == Some("vnc");
    let chosen = reply
        .displays
        .iter()
        .find(|d| Some(&d.id) == preferred.as_ref())
        .or_else(|| is_vnc.then(|| reply.displays.first()).flatten())
        .map(|d| d.id.clone());
    updates.send_modify(|s| {
        s.step = "Setting up video…";
        s.provider = if is_vnc { "VNC" } else { "v2" };
        s.selected.clone_from(&chosen);
        s.displays = std::mem::take(&mut reply.displays).into();
        s.unavailable = std::mem::take(&mut reply.unavailable).into();
    });
    if is_vnc {
        let Some(display) = chosen.filter(|_| host.target.is_none()) else {
            return Err(Failure {
                message: "This machine has no desktop to share.".into(),
                action: Some("Retry"),
            }
            .into());
        };
        return vnc::view(
            host,
            &display,
            reply.control_lease,
            commands,
            updates,
            pictures,
        )
        .await;
    }
    native::view(host, reply, open, commands, updates, pictures).await
}

fn terminal_failure(error: &anyhow::Error) -> Option<Failure> {
    if let Some(failure) = error.downcast_ref::<Failure>() {
        return Some(failure.clone());
    }
    let server = error.downcast_ref::<ServerError>()?;
    (server.status.is_client_error() || server.status.as_u16() == 501).then(|| Failure {
        message: server.message.clone(),
        action: Some("Retry"),
    })
}

pub fn refusal(reply: &Reply) -> anyhow::Error {
    let mut action = Some("Retry");
    let holder = reply.holder_name.as_deref().unwrap_or("another device");
    let supplied = |fallback: &str| reply.message.clone().unwrap_or_else(|| fallback.into());
    let message = match reply.reason.as_deref().unwrap_or(&reply.status) {
        "in-use" | "taken-over" | "busy" => {
            action = Some("View here");
            if reply.reason.as_deref() == Some("taken-over") {
                format!("Now viewing on {holder}.")
            } else {
                supplied(&format!("In use on {holder}."))
            }
        }
        "stopped-on-host" => {
            action = Some("Connect");
            supplied("Sharing was stopped on the host.")
        }
        "permission-required" | "permission-missing" => supplied(
            "The host isn’t letting Codevisor record its screen. Check Screen Recording in its System Settings.",
        ),
        "display-asleep" => supplied("The host display is asleep."),
        "session-switched" => supplied("Another user is logged in on this machine."),
        "no-display" => supplied("This machine has no display to share."),
        "update-needed" => {
            action = None;
            supplied("Update Codevisor on the host.")
        }
        "nothing-to-view" | "stopped" => return anyhow!(supplied("The stream ended.")),
        _ => supplied("This machine can’t share its screen right now."),
    };
    Failure { message, action }.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn retry_does_not_take_over_another_viewer_or_override_a_host_stop() {
        for (reason, action) in [
            ("in-use", Some("View here")),
            ("taken-over", Some("View here")),
            ("stopped-on-host", Some("Connect")),
            ("update-needed", None),
        ] {
            let reply:Reply=serde_json::from_value(json!({"version":1,"status":"stopped","displays":[],"reason":reason,"holderName":"Studio"})).unwrap();
            let failure = terminal_failure(&refusal(&reply)).unwrap();
            assert_eq!(failure.action, action);
            if action == Some("View here") {
                assert!(failure.message.contains("Studio"));
            }
        }
        assert!(terminal_failure(&anyhow!("network disconnected")).is_none());
    }

    #[test]
    fn ending_a_session_clears_remote_state() {
        let mut view = Snapshot {
            phase: Phase::Live,
            picture: Some(Arc::new(Picture::single(image::RgbaImage::new(1, 1)))),
            access: Access::Granted,
            clipboard: Some(Arc::new("text".into())),
            switching: Some("main".into()),
            ..Snapshot::default()
        };
        view.ended(Failure {
            message: "Stopped".into(),
            action: None,
        });
        assert!(!view.live());
        assert!(view.picture.is_none() && view.switching.is_none() && view.clipboard.is_none());
        assert!(view.access == Access::Viewing);
    }
}
