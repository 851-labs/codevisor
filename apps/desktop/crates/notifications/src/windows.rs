use super::*;
use std::{collections::VecDeque, path::Path};
use windows::{
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    UI::Notifications::{
        NotificationSetting, ToastNotification, ToastNotificationManager, ToastNotifier,
    },
    Win32::{
        Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC, SND_FILENAME},
        System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    },
    core::{HSTRING, IInspectable, Result, h, w},
};

const APP_ID: &str = "com.851labs.Codevisor.Rust";
const MAX_RETAINED_TOASTS: usize = 64;

pub(super) fn start(
    mut queue: mpsc::UnboundedReceiver<Command>,
    activate: mpsc::UnboundedSender<Activation>,
) {
    std::thread::Builder::new()
        .name("chat-notifications".into())
        .spawn(move || {
            // SAFETY: this worker owns its apartment and releases WinRT objects before uninitializing.
            let initialized = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok();
            let mut backend = Windows {
                activate,
                notifier: None,
                active: VecDeque::new(),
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
    activate: mpsc::UnboundedSender<Activation>,
    notifier: Option<ToastNotifier>,
    active: VecDeque<(String, ToastNotification)>,
}

impl Windows {
    fn notifier(&mut self) -> Result<ToastNotifier> {
        if let Some(notifier) = &self.notifier {
            return Ok(notifier.clone());
        }
        // Unpackaged desktop builds need their own identity in Notification Settings.
        windows_registry::CURRENT_USER
            .create(format!(r"Software\Classes\AppUserModelId\{APP_ID}"))?
            .set_string("DisplayName", "Codevisor")?;
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&APP_ID.into())?;
        self.notifier = Some(notifier.clone());
        Ok(notifier)
    }

    fn post(&mut self, banner: Banner) -> Result<bool> {
        let notifier = self.notifier()?;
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
        let mut session = None;
        if let Some(target) = banner.target {
            session = Some(target.session_id.clone());
            if let Some((tag, group)) = keys(&target.session_id) {
                toast.SetTag(&tag)?;
                toast.SetGroup(&group)?;
            }
            let activate = self.activate.clone();
            toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
                move |_, _| {
                    target.clone().dispatch(&activate);
                    Ok(())
                },
            ))?;
        }
        notifier.Show(&toast)?;
        if let Some(session) = session {
            // Retain the Activated handler even after the popup moves into history.
            self.active.push_back((session, toast));
            if self.active.len() > MAX_RETAINED_TOASTS {
                self.active.pop_front();
            }
        }
        Ok(true)
    }
}

// Both tag and group are limited to 16 characters. Preserve the full UUID.
fn keys(session: &str) -> Option<(HSTRING, HSTRING)> {
    let id = Uuid::try_parse(session).ok()?.simple().to_string();
    Some((id[..16].into(), id[16..].into()))
}

impl Backend for Windows {
    fn clear(&mut self, session: &str) {
        self.active.retain(|(id, toast)| {
            if !session.eq_ignore_ascii_case(id) {
                return true;
            }
            if let Some(notifier) = &self.notifier {
                let _ = notifier.Hide(toast);
            }
            false
        });
        if let Some((tag, group)) = keys(session)
            && let Ok(history) = ToastNotificationManager::History()
        {
            let _ = history.RemoveGroupedTagWithId(&tag, &group, &APP_ID.into());
        }
    }

    fn play(&mut self, path: &str) {
        let file = Path::new(path);
        // SAFETY: filename and alias are NUL-terminated, and no buffer playback is used.
        unsafe {
            if file.is_absolute()
                && file.is_file()
                && PlaySoundW(&HSTRING::from(path), None, SND_FILENAME | SND_ASYNC).as_bool()
            {
                return;
            }
            let _ = PlaySoundW(w!("SystemNotification"), None, SND_ALIAS | SND_ASYNC);
        }
    }

    fn show(&mut self, banner: Banner, sound: Option<&str>) -> bool {
        if !self.post(banner).unwrap_or(false) {
            return false;
        }
        if let Some(path) = sound {
            self.play(path);
        }
        true
    }
}
