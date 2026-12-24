use super::*;
use ::windows::Win32::{Foundation::E_ACCESSDENIED, UI::WindowsAndMessaging::HWND_MESSAGE};
use futures::channel::oneshot;
use std::{
    io,
    path::{Path, PathBuf},
};

pub(super) fn folder(config: &Config) -> Result<PathBuf> {
    match config {
        Config::HtmlPreview => Ok(base()?.join("HtmlPreview")),
        Config::Browser(proxy) => browser_folder(&proxy.profile),
        Config::Plugin { .. } => {
            let key = crate::history::plugin_directory_key()?;
            Ok(base()?.join("Plugins").join(key))
        }
    }
}

fn base() -> Result<PathBuf> {
    let local = dirs::data_local_dir().context("Missing app data folder")?;
    Ok(local.join("Codevisor Desktop").join("WebView2"))
}

fn browser_folder(key: &str) -> Result<PathBuf> {
    anyhow::ensure!(
        key.len() == 64 && key.bytes().all(|c| c.is_ascii_hexdigit()),
        "Invalid WebView2 profile"
    );
    Ok(base()?.join(key))
}

pub(super) fn environment(
    folder: PathBuf,
    options: CoreWebView2EnvironmentOptions,
    ready: impl FnOnce(WinResult<ICoreWebView2Environment>) + 'static,
) -> Result<()> {
    anyhow::ensure!(
        std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none(),
        "WebView2 folder override"
    );
    validate(&folder)?;
    let path = HSTRING::from(folder.as_os_str());
    let options: ICoreWebView2EnvironmentOptions = options.into();
    let callback =
        CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
            let result = status
                .and_then(|_| env.ok_or_else(|| ::windows::core::Error::from(E_POINTER)))
                .and_then(|env| verify(env, &folder));
            ready(result);
            Ok(())
        }));
    unsafe {
        CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &path, &options, &callback)?
    };
    Ok(())
}

fn verify(env: ICoreWebView2Environment, folder: &Path) -> WinResult<ICoreWebView2Environment> {
    let actual = unsafe {
        string(|value| {
            env.cast::<ICoreWebView2Environment7>()?
                .UserDataFolder(value)
        })?
    };
    if Path::new(&actual) != folder || validate(folder).is_err() {
        return Err(E_ACCESSDENIED.into());
    }
    Ok(env)
}

fn validate(folder: &Path) -> io::Result<()> {
    let path = folder.join("EBWebView").join("Default");
    for directory in path.ancestors() {
        match directory.symlink_metadata() {
            Ok(info) if info.is_dir() && !crate::history::redirected(&info) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(io::Error::other("Invalid WebView2 directory")),
        }
    }
    Ok(())
}

pub(crate) async fn clear_store(key: &str) -> io::Result<()> {
    clear(key).await.map_err(io::Error::other)
}

async fn clear(key: &str) -> Result<()> {
    let folder = browser_folder(key)?;
    validate(&folder)?;
    if !folder.try_exists()? {
        return Ok(());
    }
    let (tx, ready) = oneshot::channel();
    environment(
        folder,
        CoreWebView2EnvironmentOptions::default(),
        move |result| {
            let _ = tx.send(result);
        },
    )?;
    let env = ready.await??;
    let (tx, ready) = oneshot::channel();
    let created = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
        move |status, controller| {
            let _ =
                tx.send(status.and_then(|_| {
                    controller.ok_or_else(|| ::windows::core::Error::from(E_POINTER))
                }));
            Ok(())
        },
    ));
    unsafe { env.CreateCoreWebView2Controller(HWND_MESSAGE, &created)? };
    let controller = ResetController(ready.await??);
    clear_profile(&controller.0).await
}

struct ResetController(ICoreWebView2Controller);

impl Drop for ResetController {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.Close();
        }
    }
}

async fn clear_profile(controller: &ICoreWebView2Controller) -> Result<()> {
    let (tx, cleared) = oneshot::channel();
    let complete = ClearBrowsingDataCompletedHandler::create(Box::new(move |status| {
        let _ = tx.send(status);
        Ok(())
    }));
    unsafe {
        controller.SetIsVisible(false)?;
        let web = controller.CoreWebView2()?.cast::<ICoreWebView2_13>()?;
        let profile = web.Profile()?.cast::<ICoreWebView2Profile2>()?;
        profile.ClearBrowsingDataAll(&complete)?;
    }
    cleared.await??;
    Ok(())
}
