use super::*;
use registration::Registration;
use std::{collections::VecDeque, path::Path};
use windows::{
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    UI::Notifications::{
        NotificationSetting, ToastNotification, ToastNotificationManager, ToastNotifier,
    },
    Win32::{
        Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC, SND_FILENAME, SND_NODEFAULT, SND_SYNC},
        System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    },
    core::{HSTRING, IInspectable, PCWSTR, Result, h, w},
};

const MAX_RETAINED_TOASTS: usize = 64;
const TAG_LENGTH: usize = 16;

pub(super) fn start(
    profile: Profile,
    mut queue: mpsc::UnboundedReceiver<Command>,
    activate: mpsc::UnboundedSender<Activation>,
) {
    std::thread::Builder::new()
        .name("chat-notifications".into())
        .spawn(move || {
            let initialized = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok();
            let mut backend = Windows {
                registration: Registration::new(profile.id),
                profile,
                activate,
                notifier: None,
                active: VecDeque::new(),
                playing: false,
            };
            while let Some(command) = queue.blocking_recv() {
                backend.handle(command);
            }
            drop(backend);
            if initialized {
                unsafe { RoUninitialize() };
            }
        })
        .expect("start notification worker");
}

struct Windows {
    registration: Registration,
    profile: Profile,
    activate: mpsc::UnboundedSender<Activation>,
    notifier: Option<ToastNotifier>,
    active: VecDeque<ActiveToast>,
    playing: bool,
}

struct ActiveToast {
    toast: ToastNotification,
    chat: Option<ChatHandler>,
}

struct ChatHandler {
    key: ChatKey,
    token: i64,
}

impl ChatHandler {
    fn attach(
        toast: &ToastNotification,
        target: ChatTarget,
        activate: mpsc::UnboundedSender<Activation>,
    ) -> Result<Self> {
        let (tag, group) = keys(target.key);
        toast.SetTag(&tag)?;
        toast.SetGroup(&group)?;
        let token = toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_, _| {
                let _ = activate.send(target.activation.clone());
                Ok(())
            },
        ))?;
        Ok(Self {
            key: target.key,
            token,
        })
    }
}

impl Drop for ActiveToast {
    fn drop(&mut self) {
        if let Some(chat) = &self.chat {
            let _ = self.toast.RemoveActivated(chat.token);
        }
    }
}

impl Windows {
    fn notifier(&mut self) -> Result<Option<ToastNotifier>> {
        if !self.registration.register()? {
            return Ok(None);
        }
        if let Some(notifier) = &self.notifier {
            return Ok(Some(notifier.clone()));
        }
        let notifier =
            ToastNotificationManager::CreateToastNotifierWithId(&self.registration.app_id())?;
        self.notifier = Some(notifier.clone());
        Ok(Some(notifier))
    }

    fn post(&mut self, banner: Banner, target: Option<ChatTarget>) -> Result<bool> {
        let Some(notifier) = self.notifier()? else {
            return Ok(false);
        };
        if notifier.Setting()? != NotificationSetting::Enabled {
            return Ok(false);
        }
        let xml = XmlDocument::new()?;
        xml.LoadXml(h!(r#"<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual><audio silent="true"/></toast>"#))?;
        xml.SelectSingleNode(h!("//text[1]"))?
            .SetInnerText(&banner.title.into())?;
        xml.SelectSingleNode(h!("//text[2]"))?
            .SetInnerText(&banner.body.into())?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        let chat = target
            .map(|target| ChatHandler::attach(&toast, target, self.activate.clone()))
            .transpose()?;
        let active = ActiveToast { toast, chat };
        notifier.Show(&active.toast)?;
        self.active.push_back(active);
        if self.active.len() > MAX_RETAINED_TOASTS {
            self.active.pop_front();
        }
        Ok(true)
    }

    fn hide(&mut self, key: Option<ChatKey>) {
        self.active.retain(|active| {
            if key.is_some() && key != active.chat.as_ref().map(|chat| chat.key) {
                return true;
            }
            if let Some(notifier) = &self.notifier {
                let _ = notifier.Hide(&active.toast);
            }
            false
        });
    }

    fn clear_profile(&mut self) -> Result<()> {
        self.hide(None);
        self.notifier = None;
        if self.registration.registered()? {
            ToastNotificationManager::History()?.ClearWithId(&self.registration.app_id())?;
            self.registration.unregister()?;
        }
        Ok(())
    }
}

fn keys(key: ChatKey) -> (HSTRING, HSTRING) {
    let id = key.id();
    let (tag, group) = id.split_at(TAG_LENGTH);
    (tag.into(), group.into())
}

impl Backend for Windows {
    fn authorization_status(&mut self) -> NotificationAuthorization {
        let setting =
            ToastNotificationManager::CreateToastNotifierWithId(&self.registration.app_id())
                .and_then(|notifier| notifier.Setting());
        match setting {
            Ok(NotificationSetting::Enabled) => NotificationAuthorization::Authorized,
            Ok(
                NotificationSetting::DisabledForApplication | NotificationSetting::DisabledForUser,
            ) => NotificationAuthorization::Denied,
            Ok(
                NotificationSetting::DisabledByGroupPolicy
                | NotificationSetting::DisabledByManifest,
            ) => NotificationAuthorization::Restricted,
            _ => NotificationAuthorization::Unavailable,
        }
    }

    fn clear(&mut self, key: ChatKey) {
        self.hide(Some(key));
        if self.registration.registered().unwrap_or(false)
            && let Ok(history) = ToastNotificationManager::History()
        {
            let (tag, group) = keys(key);
            let _ = history.RemoveGroupedTagWithId(&tag, &group, &self.registration.app_id());
        }
    }

    fn reset(&mut self) -> bool {
        if self.playing {
            unsafe {
                let _ = PlaySoundW(PCWSTR::null(), None, SND_SYNC);
            }
            self.playing = false;
        }
        self.clear_profile().is_ok()
    }

    fn play(&mut self, path: &str, result: Option<oneshot::Sender<bool>>) {
        let file = Path::new(path);
        let played = self.profile.sound_file(file)
            && unsafe {
                PlaySoundW(
                    &HSTRING::from(path),
                    None,
                    SND_FILENAME | SND_ASYNC | SND_NODEFAULT,
                )
                .as_bool()
            };
        if played {
            self.playing = true;
        }
        if let Some(reply) = result {
            let _ = reply.send(played);
        } else if !played {
            self.playing = unsafe {
                PlaySoundW(w!("SystemNotification"), None, SND_ALIAS | SND_ASYNC).as_bool()
            };
        }
    }

    fn show(&mut self, banner: Banner, target: Option<ChatTarget>, sound: Option<&str>) -> bool {
        if !self.post(banner, target).unwrap_or(false) {
            return false;
        }
        if let Some(path) = sound {
            self.play(path, None);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toast_tag_and_group_fit_windows_limits_and_address_only_one_machine() {
        let profile = Profile::new(Path::new(r"C:\profiles\one")).id;
        let session = "4d875277-c3ce-427d-bfd4-7cffdb7d83c9";
        let chat = keys(profile.chat("first", session).unwrap());
        assert_eq!(chat.0.len(), 16);
        assert_eq!(chat.1.len(), 16);
        assert_eq!(
            chat,
            keys(profile.chat("first", &session.to_uppercase()).unwrap())
        );
        assert_ne!(chat, keys(profile.chat("second", session).unwrap()));
    }
}
