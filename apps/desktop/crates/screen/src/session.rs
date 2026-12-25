use std::{fmt, sync::Arc, time::Duration};

pub(crate) use crate::picture::{Picture, render_image, turned_image};
use anyhow::{Result, anyhow, bail};
use desktop_core::ServerError;
use serde_json::Value;
use tokio::{
    sync::{mpsc, watch},
    time::{self, Instant},
};

use crate::{
    api::{Display, Host, Reply, Target, Unavailable},
    clipboard::{ClipboardAction, Sharing},
    input::Input,
    native, setup,
    simulator::DeviceState,
};

mod connection;

enum Outcome {
    Ended,
    CheckDesktop,
}

pub enum Command {
    Control(Option<u64>),
    Input(Input),
    Simulator(Value),
    Switch(Arc<str>),
    Resize(Option<(u16, u16)>, Option<u8>),
    Scale(u8),
    Clipboard(ClipboardAction),
    ShareClipboard(Option<crate::clipboard::Mode>),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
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
    Setup(setup::Status),
    WaitingForSimulator,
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

#[derive(Debug)]
struct NothingToView;

impl fmt::Display for NothingToView {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Nothing to show yet.")
    }
}

impl std::error::Error for NothingToView {}

#[derive(Default, Clone)]
pub struct Snapshot {
    pub phase: Phase,
    pub desktop: Option<Arc<crate::desktop_preview::Source>>,
    pub machine: Option<Arc<crate::preferences::Machine>>,
    pub connected_at: Option<std::time::Instant>,
    pub name: String,
    pub step: &'static str,
    pub slow: bool,
    pub provider: &'static str,
    pub displays: Arc<[Display]>,
    pub unavailable: Arc<[Unavailable]>,
    pub selected: Option<String>,
    pub switching: Option<crate::selection::DisplaySwitch>,
    pub notice: Option<String>,
    pub sound: Option<native::audio::Control>,
    pub commands: Option<mpsc::Sender<Command>>,
    pub access: Access,
    pub request: Option<u64>,
    pub resizable: bool,
    pub resize_issue: Option<String>,
    pub scale: Option<u8>,
    pub device: DeviceState,
    pub picture: Option<Arc<Picture>>,
    pub painted: Option<mpsc::Sender<crate::metrics::Paint>>,
    pub metrics: crate::metrics::Metrics,
    pub cursor: crate::cursor::RemoteCursor,
    pub clipboard: Option<Arc<String>>,
    pub sharing: Sharing,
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
        self.stop_stream();
        self.phase = Phase::Failed(error);
        self.switching = None;
    }

    fn stop_stream(&mut self) {
        self.picture = None;
        self.commands = None;
        self.sound = None;
        self.painted = None;
        self.cursor = Default::default();
        self.access = Access::Viewing;
        self.request = None;
        self.clipboard = None;
        self.sharing = Sharing::default();
        self.clipboard_busy = false;
        self.resizable = false;
    }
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
    updates: Updates,
    restart: Arc<tokio::sync::Notify>,
    mut turns: watch::Receiver<usize>,
) {
    let mut tries = 0;
    let mut opened = open;
    let mut await_share = true;
    loop {
        let started = Instant::now();
        let display = updates
            .borrow()
            .picked()
            .map(str::to_owned)
            .or_else(|| preferred.clone());
        updates.send_modify(|view| {
            *view = Snapshot {
                phase: if tries == 0 {
                    Phase::Connecting
                } else {
                    Phase::Reconnecting
                },
                name: view.name.clone(),
                switching: view.switching.take(),
                selected: display.clone(),
                step: "Reaching the host…",
                ..Snapshot::default()
            };
        });
        let result = tokio::select! {
            biased;
            _ = updates.closed() => return,
            _ = restart.notified() => {
                opened = false;
                tries = 0;
                continue;
            }
            done = attempt(&host, display, opened, &updates) => done,
        };
        opened = false;
        let error = match result {
            Ok(Outcome::CheckDesktop) => {
                let resume = tokio::select! {
                    biased;
                    _ = updates.closed() => return,
                    resume = setup::check(&host.client, &updates, await_share) => resume,
                };
                if resume {
                    await_share = false;
                    tries = 0;
                    continue;
                }
                return;
            }
            Ok(Outcome::Ended) if updates.borrow().pending().is_some() => {
                tries = 0;
                continue;
            }
            Ok(Outcome::Ended) => return,
            Err(error) => error,
        };
        if updates.send_if_modified(Snapshot::fall_back) {
            tries = 0;
            continue;
        }
        let nothing = error.is::<NothingToView>();
        if matches!(host.target, Target::Simulator(_)) && nothing {
            updates.send_replace(Snapshot {
                phase: Phase::WaitingForSimulator,
                ..Default::default()
            });
            return;
        }
        if let Some(failure) = terminal_failure(&error) {
            updates.send_modify(|s| s.ended(failure));
            return;
        }
        if host.target.is_preview() && (nothing || updates.borrow().provider.is_empty()) {
            updates.send_replace(Snapshot::default());
            tries = 0;
            tokio::select! {
                _ = updates.closed() => return,
                _ = crate::preview::next_poll(&mut turns) => continue,
            }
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
            s.stop_stream();
            s.notice = Some(error.to_string());
        });
        tokio::select! {
            _ = updates.closed() => return,
            _ = restart.notified() => tries = 0,
            _ = time::sleep(Duration::from_secs(seconds)) => {}
        }
    }
}

async fn attempt(
    host: &Host,
    preferred: Option<String>,
    open: bool,
    updates: &Updates,
) -> Result<Outcome> {
    let (sender, mut commands) = mpsc::channel(256);
    let (pictures, mut frames) = watch::channel(None);
    let stream = connection::connect(host, preferred, open, &mut commands, updates, pictures);
    tokio::pin!(stream);
    let start = Instant::now();
    let mut deadline = start + FIRST_FRAME;
    let mut capture = crate::preview::CaptureWait::default();
    let mut waiting = true;
    let mut slow = false;
    let mut meter = crate::metrics::Rate::new();
    let (report, mut paints) = mpsc::channel(32);
    let mut timeline = crate::metrics::Timeline::default();
    let mut tick = time::interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            result = &mut stream => return result,
            _ = time::sleep_until(deadline), if waiting => {
                let view = updates.borrow();
                if host.target.is_preview() && let Some(extra) = capture.extension(&view, FIRST_FRAME) {
                    deadline = Instant::now() + extra;
                } else {
                    bail!("{} No response from the host.", view.step);
                }
            }
            _ = time::sleep_until(start + Duration::from_secs(4)), if waiting && !slow => {
                slow = true;
                updates.send_modify(|s| s.slow = true);
            }
            Some(paint) = paints.recv() => timeline.record(paint),
            _ = tick.tick(), if !waiting && host.target.is_desktop() => {
                if let Some(fps) = meter.sample(timeline.presented) {
                    let sample = timeline.sample();
                    updates.send_modify(|s| {
                        s.metrics.fps = Some(fps);
                        if let Some(sample) = sample {
                            s.metrics.timeline = sample;
                        }
                    });
                }
            }
            changed = frames.changed() => {
                if changed.is_err() { return stream.await; }
                let picture = frames.borrow_and_update().clone();
                updates.send_modify(|s| {
                    if waiting {
                        s.settle_on_first_picture();
                        waiting = false;
                        meter = crate::metrics::Rate::new();
                        s.commands = (!host.target.is_preview()).then(|| sender.clone());
                        s.painted = host.target.is_desktop().then(|| report.clone());
                        s.metrics.connected_in = start.elapsed();
                        s.connected_at = Some(std::time::Instant::now());
                    }
                    s.picture = picture;
                    s.phase = Phase::Live;
                });
            }
        }
    }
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
        "nothing-to-view" => return anyhow!(NothingToView).context(supplied("The stream ended.")),
        "stopped" => return anyhow!(supplied("The stream ended.")),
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
    fn a_starting_simulator_waits_for_the_next_catalog_refresh_only_on_nothing_to_view() {
        for reason in ["nothing-to-view", "stopped-on-host", "in-use", "stopped"] {
            let reply: Reply = serde_json::from_value(
                json!({"version":1,"status":"starting","displays":[],"reason":reason}),
            )
            .unwrap();
            assert_eq!(
                refusal(&reply).is::<NothingToView>(),
                reason == "nothing-to-view"
            );
        }
    }

    #[test]
    fn ending_a_session_clears_remote_state() {
        let mut view = Snapshot {
            phase: Phase::Live,
            picture: Some(Arc::new(Picture::single(image::RgbaImage::new(1, 1)))),
            access: Access::Granted,
            request: Some(7),
            sharing: Sharing::Receiving(
                crate::clipboard::Mode::Receive(7),
                Some(Arc::new("staged".into())),
            ),
            clipboard_busy: true,
            clipboard: Some(Arc::new("text".into())),
            ..Snapshot::default()
        };
        view.switch_to("main".into());
        view.ended(Failure {
            message: "Stopped".into(),
            action: None,
        });
        assert!(!view.live());
        assert!(view.picture.is_none() && view.switching.is_none() && view.clipboard.is_none());
        assert!(!view.sharing.active() && !view.clipboard_busy && view.request.is_none());
        assert!(view.access == Access::Viewing);
    }
}
