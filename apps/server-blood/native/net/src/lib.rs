#![allow(clippy::missing_safety_doc)]

pub mod crypto;
pub mod tunnel;

mod bridge;
mod bytes;

#[cfg(target_os = "linux")]
use {curl_sys as _, libz_sys as _, openssl_sys as _};

#[cfg(windows)]
use {curl_sys as _, libz_sys as _};
