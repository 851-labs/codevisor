mod development;

use anyhow::{Context, Result, ensure};
use desktop_ui::browser_sign_in;
use objc2::rc::autoreleasepool;
use objc2_foundation::{NSArray, NSBundle, NSDictionary, NSString, ns_string};
use std::{env, path::Path};

const ALPHA: &str = "com.851labs.Codevisor.Rust.Alpha";
const INVALID: &str = "Invalid Rust desktop bundle. Recreate it with the desktop launcher.";

pub(crate) fn packaged_callback(profile: &Path) -> Result<String> {
    if cfg!(debug_assertions) || env::var_os("CODEVISOR_DESKTOP_DATA").is_some() {
        let key = development::digest(&format!(
            "rust:packaged\0{}",
            profile.to_str().context(INVALID)?
        ))?;
        return Ok(format!("codevisor-dev-{}", &key[..10]));
    }
    Ok(desktop_callbacks::BUNDLE.to_owned())
}

pub(crate) fn prepare() -> Result<()> {
    let executable = env::current_exe()?;
    let Some(bundle) = app_bundle(&executable) else {
        ensure!(!development_name(&executable), INVALID);
        return Ok(());
    };

    let (identifier, scheme) = autoreleasepool(|_| bundle_identity()).context(INVALID)?;
    if identifier == ALPHA {
        ensure!(
            executable.ends_with("Contents/MacOS/Codevisor Rust Alpha"),
            INVALID
        );
        return browser_sign_in::install_bundle(&scheme, None);
    }

    let launch = development::Launch::load(bundle, &identifier)?;
    ensure!(scheme == launch.scheme, INVALID);
    launch.prepare(&executable)?;
    browser_sign_in::install_bundle(&scheme, Some(&launch.scheme))
}

fn app_bundle(executable: &Path) -> Option<&Path> {
    let directory = executable.parent()?;
    if !directory.ends_with("Contents/MacOS") {
        return None;
    }
    let bundle = directory.parent()?.parent()?;
    (bundle.extension()? == "app").then_some(bundle)
}

fn development_name(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("Codevisor Rust ("))
}

fn bundle_identity() -> Option<(String, String)> {
    let bundle = NSBundle::mainBundle();
    let identifier = bundle.bundleIdentifier()?.to_string();
    let types = bundle.objectForInfoDictionaryKey(ns_string!("CFBundleURLTypes"))?;
    let entry = types.downcast_ref::<NSArray>()?;
    if entry.count() != 1 {
        return None;
    }
    let item = entry.firstObject()?;
    let schemes = item
        .downcast_ref::<NSDictionary>()?
        .objectForKey(ns_string!("CFBundleURLSchemes"))?;
    let schemes = schemes.downcast_ref::<NSArray>()?;
    if schemes.count() != 1 {
        return None;
    }
    let scheme = schemes
        .firstObject()?
        .downcast_ref::<NSString>()?
        .to_string();
    Some((identifier, scheme))
}
