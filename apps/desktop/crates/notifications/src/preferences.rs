#[cfg(target_os = "macos")]
use std::path::Path;
use tokio::sync::oneshot;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotificationAuthorization {
    NotDetermined,
    Denied,
    Authorized,
    Provisional,
    Restricted,
    Managed,
    Unavailable,
}

pub trait NotificationService: Send + Sync + 'static {
    fn authorization_status(&self) -> oneshot::Receiver<NotificationAuthorization>;
    fn request_authorization(&self) -> oneshot::Receiver<NotificationAuthorization>;
    fn preview_sound(&self, path: &str) -> oneshot::Receiver<bool>;
    #[cfg(target_os = "macos")]
    fn set_sound_profile(&self, profile: &Path);
    #[cfg(target_os = "macos")]
    fn forget_prepared_sound(&self, path: Option<&str>) -> oneshot::Receiver<bool>;
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DeliveryPreferences<'a> {
    pub enabled: bool,
    pub system: bool,
    pub sounds: bool,
    pub finished: &'a str,
    pub action_required: &'a str,
}

impl Default for DeliveryPreferences<'_> {
    fn default() -> Self {
        Self {
            enabled: true,
            system: true,
            sounds: true,
            finished: default_sound(),
            action_required: default_sound(),
        }
    }
}

pub fn default_sound() -> &'static str {
    if cfg!(target_os = "macos") {
        "/System/Library/Sounds/Glass.aiff"
    } else if cfg!(windows) {
        r"C:\Windows\Media\Windows Notify System Generic.wav"
    } else {
        "/usr/share/sounds/freedesktop/stereo/complete.oga"
    }
}
