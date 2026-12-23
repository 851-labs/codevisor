use super::*;
use crate::cookies::{Change, Cookie};
use futures::channel::oneshot;

impl WebView {
    fn manager(&self) -> Result<ICoreWebView2CookieManager> {
        let b = self.inner.get().context("WebView2 unavailable")?;
        Ok(unsafe { b.web.cast::<ICoreWebView2_2>()?.CookieManager()? })
    }

    pub async fn read_cookies(&self) -> Result<Vec<Cookie>> {
        let (tx, rx) = oneshot::channel();
        let handler = GetCookiesCompletedHandler::create(Box::new(move |status, list| {
            let result = status
                .and_then(|_| list.ok_or_else(|| ::windows::core::Error::from(E_POINTER)))
                .and_then(read);
            let _ = tx.send(result);
            Ok(())
        }));
        unsafe {
            self.manager()?.GetCookies(PCWSTR::null(), &handler)?;
        }
        Ok(rx.await??)
    }

    pub async fn apply_cookies(&self, changes: Vec<Change>) -> Result<()> {
        let manager = self.manager()?;
        unsafe {
            for change in changes {
                if let Some(old) = change.previous {
                    manager.DeleteCookie(&native(&manager, old)?)?;
                }
                if let Some(cookie) = change.cookie {
                    manager.AddOrUpdateCookie(&native(&manager, cookie)?)?;
                }
            }
        }
        Ok(())
    }
}

fn native(manager: &ICoreWebView2CookieManager, c: Cookie) -> WinResult<ICoreWebView2Cookie> {
    unsafe {
        let result = manager.CreateCookie(
            &HSTRING::from(c.name),
            &HSTRING::from(c.value),
            &HSTRING::from(c.domain),
            &HSTRING::from(c.path),
        )?;
        result.SetIsHttpOnly(c.http_only)?;
        result.SetIsSecure(c.secure)?;
        if let Some(t) = c.expires {
            result.SetExpires(t)?;
        }
        let policy = match c.same_site.as_str() {
            "strict" => COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT,
            "none" => COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE,
            _ => COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX,
        };
        result.SetSameSite(policy)?;
        Ok(result)
    }
}

fn read(list: ICoreWebView2CookieList) -> WinResult<Vec<Cookie>> {
    unsafe {
        let mut count = 0;
        list.Count(&mut count)?;
        (0..count)
            .map(|i| {
                let c = list.GetValueAtIndex(i)?;
                let mut secure = Default::default();
                let mut http = Default::default();
                let mut session = Default::default();
                let mut expires = 0.;
                let mut policy = COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX;
                c.IsSecure(&mut secure)?;
                c.IsHttpOnly(&mut http)?;
                c.IsSession(&mut session)?;
                c.Expires(&mut expires)?;
                c.SameSite(&mut policy)?;
                let same_site = match policy {
                    COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT => "strict",
                    COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE => "none",
                    _ => "lax",
                };
                Ok(Cookie {
                    name: string(|p| c.Name(p))?,
                    value: string(|p| c.Value(p))?,
                    domain: string(|p| c.Domain(p))?,
                    path: string(|p| c.Path(p))?,
                    http_only: http.as_bool(),
                    secure: secure.as_bool(),
                    same_site: same_site.into(),
                    expires: (!session.as_bool()).then_some(expires),
                })
            })
            .collect()
    }
}
