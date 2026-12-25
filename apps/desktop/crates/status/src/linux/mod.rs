use crate::{
    menu::Actions,
    notifier::{Item, MENU_PATH, Menu},
};
mod windows;
use anyhow::{Context, Result, ensure};
use futures_util::StreamExt;
use gpui::{AsyncApp, Task, Window};
use std::time::Duration;
use tokio::time::timeout;
use windows::set_mapped;
pub use windows::{restore_after_map, window_bounds};
use zbus::{Proxy, connection::Builder, proxy::CacheProperties};

const WATCHER: &str = "org.kde.StatusNotifierWatcher";
const REGISTRATION_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) struct Tray {
    _watch: Task<()>,
}

impl Tray {
    pub(super) async fn install(cx: &AsyncApp, actions: Actions) -> Result<Self> {
        tokio::runtime::Handle::try_current().context("The tray requires a Tokio runtime")?;
        timeout(REGISTRATION_TIMEOUT, Self::register(cx, actions))
            .await
            .context("The Linux tray host did not respond")?
    }

    async fn register(cx: &AsyncApp, actions: Actions) -> Result<Self> {
        let service = format!("org.kde.StatusNotifierItem-{}-1", std::process::id());
        let connection = Builder::session()
            .name(service.as_str())
            .allow_name_replacements(false)
            .replace_existing_names(false)
            .serve_at("/StatusNotifierItem", Item::new(actions.clone())?)
            .serve_at(MENU_PATH, Menu(actions.clone()))
            .method_timeout(REGISTRATION_TIMEOUT)
            .build()
            .await?;
        let watcher = zbus::proxy::Builder::<Proxy>::new(&connection)
            .destination(WATCHER)
            .path("/StatusNotifierWatcher")
            .interface(WATCHER)
            .cache_properties(CacheProperties::No)
            .build()
            .await?;
        let mut owners = watcher.receive_owner_changed().await?;
        let mut hosts = watcher
            .receive_signal("StatusNotifierHostUnregistered")
            .await?;
        ensure!(
            host_present(&watcher).await?,
            "No Linux status notifier host is available"
        );
        watcher
            .call::<_, _, ()>("RegisterStatusNotifierItem", &(service.as_str(),))
            .await?;

        let watch = cx.spawn(async move |_| {
            loop {
                tokio::select! {
                    _ = connection.closed() => break,
                    _ = owners.next() => break,
                    signal = hosts.next() => {
                        if signal.is_none() || !host_present(&watcher).await.unwrap_or(false) {
                            break;
                        }
                    }
                }
            }
            actions.close();
        });
        Ok(Self { _watch: watch })
    }

    pub(super) fn hide(&self, window: &Window) -> Result<()> {
        set_mapped(window, false)
    }

    pub(super) fn show(&self, window: &Window) -> Result<()> {
        set_mapped(window, true)?;
        window.activate_window();
        Ok(())
    }
}

async fn host_present(watcher: &Proxy<'_>) -> zbus::Result<bool> {
    watcher.get_property("IsStatusNotifierHostRegistered").await
}
