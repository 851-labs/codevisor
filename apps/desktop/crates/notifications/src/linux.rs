use super::*;
use futures_util::StreamExt;
use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};
use tokio::{runtime::Handle, sync::Mutex, task::JoinHandle, time::timeout};
use zbus::{Connection, Proxy, Variant};

type Targets = Arc<Mutex<HashMap<u32, Activation>>>;
const BUS_NAME: &str = "org.freedesktop.Notifications";
const TIMEOUT: Duration = Duration::from_secs(5);

pub(super) fn start(
    mut queue: mpsc::UnboundedReceiver<Command>,
    activate: mpsc::UnboundedSender<Activation>,
) {
    let runtime = Handle::current();
    std::thread::Builder::new()
        .name("chat-notifications".into())
        .spawn(move || {
            let mut backend = Linux {
                runtime,
                activate,
                bus: None,
                playing: None,
            };
            while let Some(command) = queue.blocking_recv() {
                backend.handle(command);
            }
        })
        .expect("start notification worker");
}

struct Linux {
    runtime: Handle,
    activate: mpsc::UnboundedSender<Activation>,
    bus: Option<Bus>,
    playing: Option<JoinHandle<()>>,
}

impl Backend for Linux {
    fn clear(&mut self, session: &str) {
        if let Some(bus) = &self.bus {
            let _ = self
                .runtime
                .block_on(async { timeout(TIMEOUT, bus.clear(session)).await });
        }
    }

    fn show(&mut self, banner: Banner, sound: Option<&str>) -> bool {
        let posted = self.runtime.block_on(async {
            timeout(TIMEOUT, async {
                if self
                    .bus
                    .as_ref()
                    .is_none_or(|bus| bus.listener.is_finished())
                {
                    self.bus = Some(Bus::connect(self.activate.clone()).await?);
                }
                self.bus.as_ref().unwrap().post(banner).await
            })
            .await
        });
        if !matches!(posted, Ok(Ok(()))) {
            return false;
        }
        if let Some(path) = sound {
            self.play(path);
        }
        true
    }

    fn play(&mut self, path: &str) {
        if let Some(task) = self.playing.take() {
            task.abort();
        }
        let path = Path::new(path);
        let path = if path.is_absolute() && path.is_file() {
            path.to_owned()
        } else {
            Path::new("/usr/share/sounds/freedesktop/stereo/message.oga").into()
        };
        self.playing = Some(self.runtime.spawn(async move {
            for player in ["/usr/bin/pw-play", "/usr/bin/paplay", "/usr/bin/aplay"] {
                let result = tokio::process::Command::new(player)
                    .arg(&path)
                    .kill_on_drop(true)
                    .status()
                    .await;
                if result.is_ok_and(|status| status.success()) {
                    break;
                }
            }
        }));
    }
}

struct Bus {
    proxy: Proxy<'static>,
    targets: Targets,
    listener: JoinHandle<()>,
    markup: bool,
}

impl Drop for Bus {
    fn drop(&mut self) {
        self.listener.abort();
    }
}

impl Bus {
    async fn connect(activate: mpsc::UnboundedSender<Activation>) -> zbus::Result<Self> {
        let proxy = Proxy::new_owned(
            Connection::session().await?,
            BUS_NAME,
            "/org/freedesktop/Notifications",
            BUS_NAME,
        )
        .await?;
        let capabilities: Vec<String> = proxy.call("GetCapabilities", &()).await?;
        let markup = capabilities.iter().any(|item| item == "body-markup");
        let mut signals = proxy.receive_all_signals().await?;
        let targets = Targets::default();
        let pending = targets.clone();
        let listener = tokio::spawn(async move {
            while let Some(signal) = signals.next().await {
                match signal.header().member().map(|name| name.as_str()) {
                    Some("ActionInvoked") => {
                        if let Ok((id, action)) = signal.body().deserialize::<(u32, String)>()
                            && action == "default"
                            && let Some(target) = pending.lock().await.remove(&id)
                        {
                            target.dispatch(&activate);
                        }
                    }
                    Some("NotificationClosed") => {
                        if let Ok((id, _)) = signal.body().deserialize::<(u32, u32)>() {
                            pending.lock().await.remove(&id);
                        }
                    }
                    _ => {}
                }
            }
        });
        Ok(Self {
            proxy,
            targets,
            listener,
            markup,
        })
    }

    async fn post(&self, banner: Banner) -> zbus::Result<()> {
        let actions = if banner.target.is_some() {
            vec!["default", "Open chat"]
        } else {
            vec![]
        };
        let hints = HashMap::from([("suppress-sound", Variant::from(true))]);
        let body = if self.markup {
            banner
                .body
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        } else {
            banner.body
        };
        // Hold across Notify so an immediate click can't race registration of the returned ID.
        let mut targets = self.targets.lock().await;
        let id: u32 = self
            .proxy
            .call(
                "Notify",
                &(
                    "Codevisor",
                    0u32,
                    "codevisor",
                    banner.title,
                    body,
                    actions,
                    hints,
                    -1i32,
                ),
            )
            .await?;
        if let Some(target) = banner.target {
            targets.insert(id, target);
        } else {
            targets.remove(&id);
        }
        Ok(())
    }

    async fn clear(&self, session: &str) {
        let mut targets = self.targets.lock().await;
        if let Some(id) = targets.iter().find_map(|(&id, target)| {
            target
                .session_id
                .eq_ignore_ascii_case(session)
                .then_some(id)
        }) {
            targets.remove(&id);
            drop(targets);
            let _: zbus::Result<()> = self.proxy.call("CloseNotification", &(id,)).await;
        }
    }
}
