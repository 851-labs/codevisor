mod paths;

use super::Config;
use anyhow::{Context, Result, ensure};
use desktop_ui::x11;
use futures::channel::oneshot;
use gpui::{App, Task};
use gtk::glib;
use paths::Paths;
use std::{
    collections::{BTreeSet, HashMap},
    io,
};
use webkit2gtk::{
    CookieManagerExt, CookiePersistentStorage, NetworkProxyMode, NetworkProxySettings, WebContext,
    WebContextExt, WebsiteDataManager, WebsiteDataManagerExt, WebsiteDataManagerExtManual,
    WebsiteDataTypes, gio::Cancellable,
};

#[derive(Default)]
struct Runtime {
    profiles: HashMap<String, Profile>,
}

impl gpui::Global for Runtime {}

enum Profile {
    Open(WebContext),
    Clearing,
    Failed,
}

pub(super) fn context(config: &Config, cx: &mut App) -> Result<WebContext> {
    let Config::Browser(proxy) = config else {
        return Ok(WebContext::new_ephemeral());
    };
    let runtime = cx.default_global::<Runtime>();
    let key = &proxy.profile;
    let paths = Paths::for_profile(key)?;
    let mut settings = NetworkProxySettings::new(Some(proxy.base.as_str()), &[]);
    if let Some(context) = runtime.lookup(key)? {
        paths.validate()?;
        let manager = context
            .website_data_manager()
            .context("Missing WebKit storage")?;
        verify(&manager, &paths)?;
        manager.set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut settings));
        return Ok(context.clone());
    }
    paths.prepare()?;
    let context = open(&paths, Some(&mut settings))?;
    runtime
        .profiles
        .insert(key.clone(), Profile::Open(context.clone()));
    Ok(context)
}

pub(crate) fn reset(keys: BTreeSet<String>, cx: &mut App) -> Task<io::Result<()>> {
    if keys.is_empty() {
        return Task::ready(Ok(()));
    }
    let stores = match cx.default_global::<Runtime>().begin_reset(keys) {
        Ok(stores) => stores,
        Err(error) => return Task::ready(Err(error)),
    };
    cx.spawn(async move |cx| {
        let mut result = Ok(());
        for (key, context) in stores {
            let status = clear(&key, context, cx).await;
            cx.update(|cx| {
                cx.global_mut::<Runtime>().finish_reset(key, status.is_ok());
            });
            result = result.and(status.map_err(io::Error::other));
        }
        result
    })
}

impl Runtime {
    fn lookup(&self, key: &str) -> Result<Option<&WebContext>> {
        match self.profiles.get(key) {
            Some(Profile::Open(context)) => Ok(Some(context)),
            Some(_) => anyhow::bail!("Browser storage reset incomplete"),
            None => Ok(None),
        }
    }

    fn begin_reset(
        &mut self,
        keys: BTreeSet<String>,
    ) -> io::Result<Vec<(String, Option<WebContext>)>> {
        if keys
            .iter()
            .any(|key| matches!(self.profiles.get(key), Some(Profile::Clearing)))
        {
            return Err(io::Error::other("Browser storage reset in progress"));
        }
        Ok(keys
            .into_iter()
            .map(|key| {
                let prior = self.profiles.insert(key.clone(), Profile::Clearing);
                let context = match prior {
                    Some(Profile::Open(context)) => Some(context),
                    _ => None,
                };
                (key, context)
            })
            .collect())
    }

    fn finish_reset(&mut self, key: String, success: bool) {
        if success {
            self.profiles.remove(&key);
        } else {
            self.profiles.insert(key, Profile::Failed);
        }
    }
}

fn open(paths: &Paths, proxy: Option<&mut NetworkProxySettings>) -> Result<WebContext> {
    let manager = WebsiteDataManager::builder()
        .base_data_directory(paths.data()?)
        .base_cache_directory(paths.cache()?)
        .build();
    manager.set_persistent_credential_storage_enabled(false);
    verify(&manager, paths)?;
    if let Some(settings) = proxy {
        manager.set_network_proxy_settings(NetworkProxyMode::Custom, Some(settings));
    }
    manager
        .cookie_manager()
        .context("Missing WebKit cookie store")?
        .set_persistent_storage(paths.cookies()?, CookiePersistentStorage::Sqlite);
    let context = WebContext::with_website_data_manager(&manager);
    ensure!(
        context.website_data_manager().as_ref() == Some(&manager),
        "Unexpected WebKit profile"
    );
    Ok(context)
}

fn verify(manager: &WebsiteDataManager, paths: &Paths) -> Result<()> {
    ensure!(
        !manager.is_ephemeral()
            && !manager.is_persistent_credential_storage_enabled()
            && manager.base_data_directory().as_deref() == Some(paths.data()?)
            && manager.base_cache_directory().as_deref() == Some(paths.cache()?),
        "Unexpected WebKit storage"
    );
    Ok(())
}

async fn clear(key: &str, context: Option<WebContext>, cx: &gpui::AsyncApp) -> Result<()> {
    let paths = Paths::for_profile(key)?;
    if !paths.exists()? && context.is_none() {
        return Ok(());
    }
    let _pump = cx.update(x11::pump)?;
    let context = match context {
        Some(context) => context,
        None => open(&paths, None)?,
    };
    let manager = context
        .website_data_manager()
        .context("Missing WebKit storage")?;
    verify(&manager, &paths)?;
    let (tx, rx) = oneshot::channel();
    manager.clear(
        WebsiteDataTypes::ALL,
        glib::TimeSpan::from_seconds(0),
        None::<&Cancellable>,
        move |status| {
            let _ = tx.send(status);
        },
    );
    Ok(rx.await??)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reset_blocks_reopening_until_each_profile_is_successfully_cleared() -> Result<()> {
        let mut runtime = Runtime::default();
        let keys = || BTreeSet::from(["first".to_owned(), "second".to_owned()]);
        let stores = runtime.begin_reset(keys())?;
        assert_eq!(stores.len(), 2);
        assert!(runtime.lookup("first").is_err());
        assert!(runtime.lookup("second").is_err());
        assert!(runtime.lookup("other")?.is_none());
        assert!(runtime.begin_reset(keys()).is_err());

        runtime.finish_reset("first".into(), false);
        runtime.finish_reset("second".into(), true);
        assert!(runtime.lookup("first").is_err());
        assert!(runtime.lookup("second")?.is_none());
        runtime.begin_reset(BTreeSet::from(["first".into()]))?;
        runtime.finish_reset("first".into(), true);
        assert!(runtime.lookup("first")?.is_none());
        Ok(())
    }
}
