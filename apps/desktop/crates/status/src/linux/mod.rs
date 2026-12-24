use crate::{
    menu::Actions,
    notifier::{Item, MENU_PATH, Menu},
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::StreamExt;
use gpui::{AsyncApp, Task, Window};
use raw_window_handle::{HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle};
use std::time::Duration;
use tokio::time::timeout;
use x11rb::{connection::Connection, protocol::xproto::ConnectionExt, xcb_ffi::XCBConnection};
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

fn set_mapped(window: &Window, show: bool) -> Result<()> {
    let handle = HasWindowHandle::window_handle(window)?;
    let display = window.display_handle()?;
    match (handle.as_raw(), display.as_raw()) {
        (RawWindowHandle::Xcb(xid), RawDisplayHandle::Xcb(display)) => {
            let connection = display
                .connection
                .context("Missing X11 display connection")?;
            let xcb =
                unsafe { XCBConnection::from_raw_xcb_connection(connection.as_ptr(), false)? };
            if show {
                xcb.map_window(xid.window.get())?;
            } else {
                xcb.unmap_window(xid.window.get())?;
            }
            xcb.flush()?;
        }
        (RawWindowHandle::Wayland(_), RawDisplayHandle::Wayland(_)) => {
            if !show {
                window.minimize_window();
            }
        }
        _ => bail!("Unsupported Linux window handle"),
    }
    Ok(())
}
