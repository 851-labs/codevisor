use super::*;
use crate::cookies::{Change, Cookie};
use soup::SameSitePolicy;
use webkit2gtk::CookieManagerExt;

impl WebView {
    fn manager(&self) -> Result<webkit2gtk::CookieManager> {
        self.web
            .website_data_manager()
            .and_then(|m| m.cookie_manager())
            .context("No cookie store")
    }

    pub async fn read_cookies(&self) -> Result<Vec<Cookie>> {
        let all = all_cookies(self.manager()?).await?;
        Ok(all
            .into_iter()
            .filter_map(|mut c| {
                let policy = match c.same_site_policy() {
                    SameSitePolicy::Strict => "strict",
                    SameSitePolicy::Lax => "lax",
                    SameSitePolicy::None => "none",
                    _ => "unspecified",
                };
                Some(Cookie {
                    name: c.name()?.to_string(),
                    value: c.value()?.to_string(),
                    domain: c.domain()?.to_string(),
                    path: c.path()?.to_string(),
                    secure: c.is_secure(),
                    http_only: c.is_http_only(),
                    same_site: policy.into(),
                    expires: c.expires().map(|date| date.to_unix() as f64),
                })
            })
            .collect())
    }

    pub async fn apply_cookies(&self, changes: Vec<Change>) -> Result<()> {
        let manager = self.manager()?;
        for change in changes {
            if let Some(old) = change.previous {
                manager.delete_cookie_future(&mut native(old)).await?;
            }
            if let Some(cookie) = change.cookie {
                manager.add_cookie_future(&mut native(cookie)).await?;
            }
        }
        Ok(())
    }
}

fn native(cookie: Cookie) -> soup::Cookie {
    let mut value = soup::Cookie::new(
        &cookie.name,
        &cookie.value,
        &cookie.domain,
        &cookie.path,
        -1,
    );
    value.set_secure(cookie.secure);
    value.set_http_only(cookie.http_only);
    value.set_same_site_policy(match cookie.same_site.as_str() {
        "strict" => SameSitePolicy::Strict,
        "none" => SameSitePolicy::None,
        _ => SameSitePolicy::Lax,
    });
    if let Some(expiry) = cookie.expires
        && let Ok(date) = glib::DateTime::from_unix_utc(expiry as i64)
    {
        value.set_expires(&date);
    }
    value
}

// WebKitGTK 2.42 returns the complete store. Reading "/" per domain would
// misinterpret path-scoped cookies as deletions during synchronization.
async fn all_cookies(manager: webkit2gtk::CookieManager) -> Result<Vec<soup::Cookie>> {
    use futures::channel::oneshot;
    use glib::translate::{FromGlibPtrContainer, ToGlibPtr, from_glib_full};
    use std::ptr::null_mut;
    use webkit2gtk_sys as wk;

    type Reply = oneshot::Sender<Result<Vec<soup::Cookie>, glib::Error>>;
    unsafe extern "C" fn complete(
        manager: *mut glib::gobject_ffi::GObject,
        result: *mut gtk::gio::ffi::GAsyncResult,
        sender: glib::ffi::gpointer,
    ) {
        // SAFETY: GLib calls once on the initiating main context. The finish
        // function transfers ownership of the list and all of its items.
        unsafe {
            let reply = Box::from_raw(sender.cast::<Reply>());
            let mut error = null_mut();
            let items = wk::webkit_cookie_manager_get_all_cookies_finish(
                manager.cast(),
                result,
                &mut error,
            );
            let _ = reply.send(if error.is_null() {
                Ok(FromGlibPtrContainer::from_glib_full(items))
            } else {
                Err(from_glib_full(error))
            });
        }
    }
    let (sender, receiver) = oneshot::channel();
    let sender: Box<Reply> = Box::new(sender);
    // SAFETY: WebKit retains the source until completion. The callback owns
    // the sender even if the receiving pane goes away.
    unsafe {
        wk::webkit_cookie_manager_get_all_cookies(
            manager.to_glib_none().0,
            null_mut(),
            Some(complete),
            Box::into_raw(sender).cast(),
        );
    }
    Ok(receiver.await??)
}
