mod preferences;
use identity::{ChatKey, Profile, ProfileId};
pub use preferences::{
    DeliveryPreferences, NotificationAuthorization, NotificationService, default_sound,
};
use std::path::Path;
use tokio::sync::{mpsc, oneshot};

mod identity;
#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
mod prepared;
#[cfg(windows)]
mod registration;
#[cfg(target_os = "macos")]
mod requests;
mod sound;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatAttentionKind {
    Finished,
    ActionRequired,
}

pub struct BotMessagePreview {
    pub text: String,
    pub attachment_names: Vec<String>,
}

pub struct ChatAttentionEvent {
    pub session_id: String,
    pub server_id: String,
    pub session_title: String,
    pub kind: ChatAttentionKind,
    pub bot_message: Option<BotMessagePreview>,
}

impl std::fmt::Debug for BotMessagePreview {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BotMessagePreview").finish_non_exhaustive()
    }
}

impl std::fmt::Debug for ChatAttentionEvent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChatAttentionEvent")
            .field("kind", &self.kind)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Activation {
    pub session_id: String,
    pub server_id: String,
}

#[derive(Clone)]
pub struct ChatNotificationManager {
    profile: ProfileId,
    commands: mpsc::UnboundedSender<Command>,
}

impl ChatNotificationManager {
    pub fn disabled(directory: &Path) -> Self {
        Self {
            profile: Profile::new(directory).id,
            commands: mpsc::unbounded_channel().0,
        }
    }

    pub fn for_profile(directory: &Path) -> (Self, mpsc::UnboundedReceiver<Activation>) {
        let profile = Profile::new(directory);
        let (commands, queue) = mpsc::unbounded_channel();
        let (activate, activations) = mpsc::unbounded_channel();
        let manager = Self {
            profile: profile.id,
            commands,
        };
        platform::start(profile, queue, activate);
        (manager, activations)
    }

    pub fn prepare_authorization_if_needed(&self, settings: DeliveryPreferences<'_>) {
        if settings.enabled && settings.system {
            let _ = self.commands.send(Command::Prepare);
        }
    }

    pub fn deliver(
        &self,
        event: ChatAttentionEvent,
        settings: DeliveryPreferences<'_>,
        app_active: bool,
    ) {
        if !settings.enabled {
            return;
        }
        let target = Activation {
            server_id: event.server_id,
            session_id: event.session_id,
        };
        let Some(target) = target.scoped(self.profile) else {
            return;
        };
        let banner = (!app_active && settings.system)
            .then(|| Banner::chat(event.kind, event.session_title, event.bot_message));
        let _ = self.commands.send(Command::Deliver {
            target,
            banner,
            sound: event.kind.sound(settings),
        });
    }

    pub fn clear_notifications(&self, server_id: &str, session_id: &str) {
        if let Some(key) = self.profile.chat(server_id, session_id) {
            let _ = self.commands.send(Command::Clear(key));
        }
    }

    pub fn reset_profile(&self) -> oneshot::Receiver<bool> {
        self.response(Command::Reset)
    }

    pub fn send_test_notification(
        &self,
        kind: ChatAttentionKind,
        settings: DeliveryPreferences<'_>,
    ) -> impl Future<Output = bool> + Send + 'static + use<> {
        let (reply, result) = oneshot::channel();
        let banner = Banner {
            title: kind.title().into(),
            body: "Notification Test".into(),
            #[cfg(target_os = "macos")]
            kind,
        };
        let _ = self.commands.send(Command::Test {
            banner,
            sound: kind.sound(settings),
            reply,
        });
        async move { result.await.unwrap_or(false) }
    }

    pub fn play_preview(&self, kind: ChatAttentionKind, settings: DeliveryPreferences<'_>) {
        self.play_sample(kind.path(settings));
    }

    pub fn play_sample(&self, path: &str) {
        let _ = self.commands.send(Command::Play(path.into(), None));
    }

    fn response<T>(
        &self,
        command: impl FnOnce(oneshot::Sender<T>) -> Command,
    ) -> oneshot::Receiver<T> {
        let (reply, response) = oneshot::channel();
        let _ = self.commands.send(command(reply));
        response
    }
}

impl NotificationService for ChatNotificationManager {
    fn authorization_status(&self) -> oneshot::Receiver<NotificationAuthorization> {
        self.response(Command::AuthorizationStatus)
    }

    fn request_authorization(&self) -> oneshot::Receiver<NotificationAuthorization> {
        self.response(Command::RequestAuthorization)
    }

    fn preview_sound(&self, path: &str) -> oneshot::Receiver<bool> {
        self.response(|reply| Command::Play(path.into(), Some(reply)))
    }

    #[cfg(target_os = "macos")]
    fn set_sound_profile(&self, profile: &Path) {
        if Profile::new(profile).id == self.profile {
            let _ = self.commands.send(Command::ConfigureSounds);
        }
    }

    #[cfg(target_os = "macos")]
    fn forget_prepared_sound(&self, path: Option<&str>) -> oneshot::Receiver<bool> {
        self.response(|reply| Command::ForgetSound(path.map(str::to_owned), reply))
    }
}

impl ChatAttentionKind {
    fn title(self) -> &'static str {
        match self {
            Self::Finished => "Chat finished",
            Self::ActionRequired => "Action required",
        }
    }

    fn path(self, settings: DeliveryPreferences<'_>) -> &str {
        match self {
            Self::Finished => settings.finished,
            Self::ActionRequired => settings.action_required,
        }
    }

    fn sound(self, settings: DeliveryPreferences<'_>) -> Option<String> {
        settings.sounds.then(|| self.path(settings).to_owned())
    }
}

enum Command {
    Prepare,
    AuthorizationStatus(oneshot::Sender<NotificationAuthorization>),
    RequestAuthorization(oneshot::Sender<NotificationAuthorization>),
    #[cfg(target_os = "macos")]
    ConfigureSounds,
    #[cfg(target_os = "macos")]
    ForgetSound(Option<String>, oneshot::Sender<bool>),
    Clear(ChatKey),
    Reset(oneshot::Sender<bool>),
    Play(String, Option<oneshot::Sender<bool>>),
    Deliver {
        target: ChatTarget,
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
    #[cfg(target_os = "macos")]
    kind: ChatAttentionKind,
}

impl Banner {
    fn chat(kind: ChatAttentionKind, title: String, message: Option<BotMessagePreview>) -> Self {
        let name = if title.is_empty() {
            "Chat".into()
        } else {
            title
        };
        let (title, body) = match message {
            None => (kind.title().into(), name),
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
            kind,
        }
    }
}

struct ChatTarget {
    key: ChatKey,
    activation: Activation,
}

impl Activation {
    fn scoped(self, profile: ProfileId) -> Option<ChatTarget> {
        Some(ChatTarget {
            key: profile.chat(&self.server_id, &self.session_id)?,
            activation: self,
        })
    }
}

trait Backend {
    fn authorization_status(&mut self) -> NotificationAuthorization {
        NotificationAuthorization::Managed
    }
    fn request_authorization(&mut self) -> NotificationAuthorization {
        self.authorization_status()
    }
    #[cfg(target_os = "macos")]
    fn configure_sounds(&mut self);
    #[cfg(target_os = "macos")]
    fn forget_prepared_sound(&mut self, path: Option<&str>) -> bool;
    fn clear(&mut self, key: ChatKey);
    fn reset(&mut self) -> bool;
    fn play(&mut self, path: &str, result: Option<oneshot::Sender<bool>>);
    fn show(&mut self, banner: Banner, target: Option<ChatTarget>, sound: Option<&str>) -> bool;

    fn handle(&mut self, command: Command) {
        match command {
            Command::Prepare => {
                self.request_authorization();
            }
            Command::AuthorizationStatus(reply) => {
                let _ = reply.send(self.authorization_status());
            }
            Command::RequestAuthorization(reply) => {
                let _ = reply.send(self.request_authorization());
            }
            #[cfg(target_os = "macos")]
            Command::ConfigureSounds => self.configure_sounds(),
            #[cfg(target_os = "macos")]
            Command::ForgetSound(path, reply) => {
                let _ = reply.send(self.forget_prepared_sound(path.as_deref()));
            }
            Command::Clear(key) => self.clear(key),
            Command::Reset(reply) => {
                let _ = reply.send(self.reset());
            }
            Command::Play(path, result) => self.play(&path, result),
            Command::Deliver {
                target,
                banner,
                sound,
            } => {
                self.clear(target.key);
                let posted =
                    banner.is_some_and(|banner| self.show(banner, Some(target), sound.as_deref()));
                if !posted && let Some(path) = sound {
                    self.play(&path, None);
                }
            }
            Command::Test {
                banner,
                sound,
                reply,
            } => {
                let _ = reply.send(self.show(banner, None, sound.as_deref()));
            }
        }
    }
}

#[cfg(test)]
mod tests;
