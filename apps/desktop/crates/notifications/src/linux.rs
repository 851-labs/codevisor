use super::*;
use futures_util::StreamExt;
use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};
use tokio::{runtime::Handle, sync::Mutex, task::JoinHandle, time::timeout};
use zbus::{Connection, Proxy, Variant};

const BUS_NAME: &str = "org.freedesktop.Notifications";
const BUS_PATH: &str = "/org/freedesktop/Notifications";
const TIMEOUT: Duration = Duration::from_secs(5);

pub(super) fn start(
    profile: Profile,
    mut queue: mpsc::UnboundedReceiver<Command>,
    activate: mpsc::UnboundedSender<Activation>,
) {
    let runtime = Handle::current();
    std::thread::Builder::new()
        .name("chat-notifications".into())
        .spawn(move || {
            let mut backend = Linux {
                profile,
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
    profile: Profile,
    runtime: Handle,
    activate: mpsc::UnboundedSender<Activation>,
    bus: Option<Bus>,
    playing: Option<JoinHandle<()>>,
}

impl Linux {
    fn close(&self, key: Option<ChatKey>) -> bool {
        let Some(bus) = self.bus.as_ref().filter(|bus| !bus.listener.is_finished()) else {
            return true;
        };
        self.runtime
            .block_on(async { timeout(TIMEOUT, bus.close(key)).await.unwrap_or(false) })
    }
}

impl Backend for Linux {
    fn clear(&mut self, key: ChatKey) {
        self.close(Some(key));
    }

    fn reset(&mut self) -> bool {
        if let Some(task) = self.playing.take() {
            task.abort();
        }
        self.close(None)
    }

    fn show(&mut self, banner: Banner, target: Option<ChatTarget>, sound: Option<&str>) -> bool {
        let posted = self.runtime.block_on(async {
            timeout(TIMEOUT, async {
                if self
                    .bus
                    .as_ref()
                    .is_none_or(|bus| bus.listener.is_finished())
                {
                    self.bus = Some(Bus::connect(self.profile.id, self.activate.clone()).await?);
                }
                self.bus.as_ref().unwrap().post(banner, target).await
            })
            .await
        });
        if !matches!(posted, Ok(Ok(()))) {
            return false;
        }
        if let Some(path) = sound {
            self.play(path, None);
        }
        true
    }

    fn play(&mut self, path: &str, result: Option<oneshot::Sender<bool>>) {
        if let Some(task) = self.playing.take() {
            task.abort();
        }
        let path = Path::new(path).to_owned();
        let available = self.profile.sound_file(&path);
        self.playing = Some(self.runtime.spawn(async move {
            let played = available && play_file(&path).await;
            if let Some(reply) = result {
                let _ = reply.send(played);
            } else if !played {
                play_file(Path::new(
                    "/usr/share/sounds/freedesktop/stereo/message.oga",
                ))
                .await;
            }
        }));
    }
}

async fn play_file(path: &Path) -> bool {
    for player in ["/usr/bin/pw-play", "/usr/bin/paplay", "/usr/bin/aplay"] {
        let result = tokio::process::Command::new(player)
            .arg(path)
            .kill_on_drop(true)
            .stderr(std::process::Stdio::null())
            .status()
            .await;
        if result.is_ok_and(|status| status.success()) {
            return true;
        }
    }
    false
}

struct Bus {
    profile: ProfileId,
    proxy: Proxy<'static>,
    targets: Arc<Mutex<Targets>>,
    listener: JoinHandle<()>,
    markup: bool,
}

impl Drop for Bus {
    fn drop(&mut self) {
        self.listener.abort();
    }
}

impl Bus {
    async fn connect(
        profile: ProfileId,
        activate: mpsc::UnboundedSender<Activation>,
    ) -> zbus::Result<Self> {
        let connection = Connection::session().await?;
        let service = Proxy::new_owned(connection.clone(), BUS_NAME, BUS_PATH, BUS_NAME).await?;
        let reply = service.call_method("GetCapabilities", &()).await?;
        let owner = reply
            .header()
            .sender()
            .ok_or(zbus::Error::MissingField)?
            .to_owned();
        let proxy = Proxy::new_owned(connection, owner, BUS_PATH, BUS_NAME).await?;
        let capabilities: Vec<String> = reply.body().deserialize()?;
        let markup = capabilities.iter().any(|item| item == "body-markup");
        let mut signals = proxy.receive_all_signals().await?;
        let mut owners = service.receive_owner_changed().await?;
        let targets = Arc::new(Mutex::new(Targets::default()));
        let pending = targets.clone();
        let listener = tokio::spawn(async move {
            loop {
                let signal = tokio::select! {
                    _ = owners.next() => break,
                    signal = signals.next() => signal,
                };
                let Some(signal) = signal else { break };
                match signal.header().member().map(|name| name.as_str()) {
                    Some("ActionInvoked") => {
                        if let Ok((id, action)) = signal.body().deserialize::<(u32, String)>()
                            && action == "default"
                            && let Some(target) = pending.lock().await.activate(id)
                        {
                            let _ = activate.send(target);
                        }
                    }
                    Some("NotificationClosed") => {
                        if let Ok((id, _)) = signal.body().deserialize::<(u32, u32)>() {
                            pending.lock().await.closed(id);
                        }
                    }
                    _ => {}
                }
            }
        });
        Ok(Self {
            profile,
            proxy,
            targets,
            listener,
            markup,
        })
    }

    async fn post(&self, banner: Banner, target: Option<ChatTarget>) -> zbus::Result<()> {
        let actions = if target.is_some() {
            vec!["default", "Open chat"]
        } else {
            vec![]
        };
        let mut hints = HashMap::from([
            ("suppress-sound", Variant::from(true)),
            ("desktop-entry", Variant::from(self.profile.app_id())),
        ]);
        if let Some(chat) = &target {
            hints.insert("x-dunst-stack-tag", Variant::from(chat.key.id()));
        }
        let body = if self.markup {
            banner
                .body
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        } else {
            banner.body
        };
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
        targets.posted(id, target);
        Ok(())
    }

    async fn close(&self, key: Option<ChatKey>) -> bool {
        let ids = self.targets.lock().await.dismiss(key);
        let mut complete = true;
        for id in ids {
            if !self.targets.lock().await.contains(id) {
                continue;
            }
            let result: zbus::Result<()> = self.proxy.call("CloseNotification", &(id,)).await;
            let mut targets = self.targets.lock().await;
            if result.is_ok() {
                targets.closed(id);
            } else if targets.contains(id) {
                complete = false;
            }
        }
        complete
    }
}

#[derive(Default)]
struct Targets(HashMap<u32, Entry>);

struct Entry {
    key: Option<ChatKey>,
    activation: Option<Activation>,
}

impl Targets {
    fn contains(&self, id: u32) -> bool {
        self.0.contains_key(&id)
    }

    fn posted(&mut self, id: u32, target: Option<ChatTarget>) {
        self.0.insert(
            id,
            Entry {
                key: target.as_ref().map(|chat| chat.key),
                activation: target.map(|chat| chat.activation),
            },
        );
    }

    fn activate(&mut self, id: u32) -> Option<Activation> {
        self.0.get_mut(&id)?.activation.take()
    }

    fn closed(&mut self, id: u32) {
        self.0.remove(&id);
    }

    fn dismiss(&mut self, key: Option<ChatKey>) -> Vec<u32> {
        self.0
            .iter_mut()
            .filter(|(_, entry)| key.is_none() || entry.key == key)
            .map(|(&id, entry)| {
                entry.activation = None;
                id
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clear_disarms_matching_banners_and_reset_includes_tests_and_retries() {
        let profile = Profile::new(Path::new("profiles/one")).id;
        let target = |server: &str| {
            Activation {
                server_id: server.into(),
                session_id: "4d875277-c3ce-427d-bfd4-7cffdb7d83c9".into(),
            }
            .scoped(profile)
        };
        let mut active = Targets::default();
        active.posted(1, target("first"));
        active.posted(2, target("second"));
        active.posted(3, None);
        active.posted(4, target("first"));
        let mut cleared = active.dismiss(Some(target("first").unwrap().key));
        cleared.sort_unstable();
        assert_eq!(cleared, [1, 4]);
        assert!(active.activate(1).is_none());
        assert!(active.activate(4).is_none());
        active.closed(1);
        assert_eq!(active.activate(2).unwrap().server_id, "second");
        assert!(active.activate(2).is_none());
        assert!(active.activate(3).is_none());
        let mut reset = active.dismiss(None);
        reset.sort_unstable();
        assert_eq!(reset, [2, 3, 4]);
    }
}
