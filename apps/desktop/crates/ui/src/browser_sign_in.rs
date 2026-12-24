#[cfg(any(target_os = "linux", windows))]
mod registration;
#[cfg(any(target_os = "linux", windows))]
pub use registration::{disconnected, install, ready, scheme, setting};

#[cfg(target_os = "macos")]
static SCHEME: std::sync::OnceLock<String> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
pub fn install_bundle(declared: &str, development: Option<&str>) -> anyhow::Result<()> {
    let custom = std::env::var_os("CODEVISOR_DESKTOP_DATA").is_some();
    if let Some(scheme) = desktop_callbacks::macos_scheme(declared, development, custom) {
        anyhow::ensure!(
            SCHEME.set(scheme.to_owned()).is_ok(),
            "Callback already configured"
        );
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn scheme(_: &gpui::App) -> Option<String> {
    SCHEME.get().cloned()
}

#[cfg(target_os = "macos")]
pub fn ready(_: &gpui::App) -> bool {
    SCHEME.get().is_some()
}
