mod link;
mod state;

pub use link::{Kind, PluginResponse, classify, plugin_response, valid_scheme};
pub use state::plugin_return_state;

pub const BUNDLE: &str = "codevisor-dev-d45f39c0ae";

fn needs_profile_scheme(custom_profile: bool) -> bool {
    cfg!(debug_assertions) || custom_profile
}

pub fn macos_scheme<'a>(
    declared: &'a str,
    development: Option<&str>,
    custom_profile: bool,
) -> Option<&'a str> {
    if declared == BUNDLE {
        return (development.is_none() && !needs_profile_scheme(custom_profile))
            .then_some(declared);
    }
    (link::rust_scheme(declared) && development == Some(declared)).then_some(declared)
}

#[cfg(any(target_os = "linux", windows, test))]
mod forwarding;
#[cfg(any(target_os = "linux", windows, test))]
mod ipc;
#[cfg(any(target_os = "linux", windows, test))]
mod registration;

#[cfg(any(target_os = "linux", windows, test))]
use forwarding::{FLAG, invalid};
#[cfg(any(target_os = "linux", windows, test))]
pub use {
    forwarding::{Callbacks, Launch},
    ipc::Listener,
    registration::Registration,
};

#[cfg(test)]
mod tests;
