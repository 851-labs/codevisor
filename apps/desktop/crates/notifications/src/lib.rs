//! Ordered native chat alerts. The host detects session transitions and owns navigation.
use desktop_settings::SettingsPreferences;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatAttentionKind {
    Finished,
    ActionRequired,
}

#[derive(Debug)]
pub struct BotMessagePreview {
    pub text: String,
    pub attachment_names: Vec<String>,
}

#[derive(Debug)]
pub struct ChatAttentionEvent {
    pub session_id: String,
    pub server_id: String,
    pub session_title: String,
    pub kind: ChatAttentionKind,
    pub bot_message: Option<BotMessagePreview>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Activation {
    pub session_id: String,
    pub server_id: String,
}

/// Create once at launch. Clones share one FIFO so clearing cannot overtake posting.
#[derive(Clone)]
pub struct ChatNotificationManager {
    commands: mpsc::UnboundedSender<Command>,
}

impl ChatNotificationManager {
    pub fn new() -> (Self, mpsc::UnboundedReceiver<Activation>) {
        let (commands, queue) = mpsc::unbounded_channel();
        let (activate, activations) = mpsc::unbounded_channel();
        platform::start(queue, activate);
        (Self { commands }, activations)
    }

    /// Call at launch and when the user enables system notifications.
    pub fn prepare_authorization_if_needed(&self, settings: &SettingsPreferences) {
        if settings.notifications_enabled && settings.system_notifications_enabled {
            let _ = self.commands.send(Command::Prepare);
        }
    }

    pub fn deliver(
        &self,
        event: ChatAttentionEvent,
        settings: &SettingsPreferences,
        app_active: bool,
    ) {
        if !settings.notifications_enabled {
            return;
        }
        let sound = event.kind.sound(settings);
        let session = event.session_id.clone();
        let banner =
            (!app_active && settings.system_notifications_enabled).then(|| Banner::chat(event));
        let _ = self.commands.send(Command::Deliver {
            session,
            banner,
            sound,
        });
    }

    pub fn clear_notifications(&self, session_id: &str) {
        let _ = self.commands.send(Command::Clear(session_id.into()));
    }

    /// A user-initiated test ignores the delivery switches, but honors sound and OS permission.
    pub async fn send_test_notification(
        &self,
        kind: ChatAttentionKind,
        settings: &SettingsPreferences,
    ) -> bool {
        let (reply, result) = oneshot::channel();
        let banner = Banner {
            title: kind.title().into(),
            body: "Notification Test".into(),
            target: None,
            #[cfg(target_os = "macos")]
            kind,
        };
        let _ = self.commands.send(Command::Test {
            banner,
            sound: kind.sound(settings),
            reply,
        });
        result.await.unwrap_or(false)
    }

    pub fn play_preview(&self, kind: ChatAttentionKind, settings: &SettingsPreferences) {
        self.play_sample(kind.path(settings));
    }

    pub fn play_sample(&self, path: &str) {
        let _ = self.commands.send(Command::Play(path.into()));
    }
}

impl ChatAttentionKind {
    fn title(self) -> &'static str {
        match self {
            Self::Finished => "Chat finished",
            Self::ActionRequired => "Action required",
        }
    }

    fn path(self, settings: &SettingsPreferences) -> &str {
        match self {
            Self::Finished => &settings.chat_finished_sound_path,
            Self::ActionRequired => &settings.action_required_sound_path,
        }
    }

    fn sound(self, settings: &SettingsPreferences) -> Option<String> {
        settings
            .notification_sounds_enabled
            .then(|| self.path(settings).to_owned())
    }
}

enum Command {
    Prepare,
    Clear(String),
    Play(String),
    Deliver {
        session: String,
        banner: Option<Banner>,
        sound: Option<String>,
    },
    Test {
        banner: Banner,
        sound: Option<String>,
        reply: oneshot::Sender<bool>,
    },
}

struct Banner {
    title: String,
    body: String,
    target: Option<Activation>,
    #[cfg(target_os = "macos")]
    kind: ChatAttentionKind,
}

impl Banner {
    fn chat(event: ChatAttentionEvent) -> Self {
        let name = if event.session_title.is_empty() {
            "Chat".into()
        } else {
            event.session_title
        };
        let (title, body) = match event.bot_message {
            None => (event.kind.title().into(), name),
            Some(mut message) => {
                if !message.attachment_names.is_empty() {
                    if !message.text.is_empty() {
                        message.text.push('\n');
                    }
                    message.text.push_str("📎 ");
                    message.text.push_str(&message.attachment_names.join(", "));
                }
                (name, message.text)
            }
        };
        Self {
            title,
            body,
            #[cfg(target_os = "macos")]
            kind: event.kind,
            target: Some(Activation {
                session_id: event.session_id,
                server_id: event.server_id,
            }),
        }
    }
}

impl Activation {
    fn dispatch(self, sender: &mpsc::UnboundedSender<Self>) {
        if Uuid::try_parse(&self.session_id).is_ok() {
            let _ = sender.send(self);
        }
    }
}

trait Backend {
    fn prepare(&mut self) {}
    fn clear(&mut self, session: &str);
    fn play(&mut self, path: &str);
    fn show(&mut self, banner: Banner, sound: Option<&str>) -> bool;

    fn handle(&mut self, command: Command) {
        match command {
            Command::Prepare => self.prepare(),
            Command::Clear(session) => self.clear(&session),
            Command::Play(path) => self.play(&path),
            Command::Deliver {
                session,
                banner,
                sound,
            } => {
                self.clear(&session);
                let posted = banner.is_some_and(|banner| self.show(banner, sound.as_deref()));
                if !posted && let Some(path) = sound {
                    self.play(&path);
                }
            }
            Command::Test {
                banner,
                sound,
                reply,
            } => {
                let _ = reply.send(self.show(banner, sound.as_deref()));
            }
        }
    }
}

#[cfg(test)]
mod tests;
