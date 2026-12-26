use super::*;
use Kind::{Cloud, Device, Direct};
use futures_lite::future::{block_on, poll_once};
use std::{collections::HashMap, pin::pin};

const SERVER: &str = "https://server.test";
const PROFILE: &str = "mock/profile-a";

#[derive(Default)]
pub(super) struct Backend {
    entries: HashMap<Key, Secret>,
    failure: Option<Failure>,
    calls: usize,
}

impl Backend {
    pub(super) fn execute(&mut self, key: Key, operation: Operation) -> Reply {
        self.calls += 1;
        if let Some(error) = self.failure.take() {
            return Err(error);
        }
        match operation {
            Operation::Get => self
                .entries
                .get(&key)
                .cloned()
                .map(Some)
                .ok_or(Failure::Missing),
            Operation::Set(value) => {
                self.entries.insert(key, value);
                Ok(None)
            }
            Operation::Delete => self
                .entries
                .remove(&key)
                .map(|_| None)
                .ok_or(Failure::Missing),
        }
    }
}

fn reopen(store: &Store, dir: &Path) -> Store {
    Store {
        backend: store.backend.clone(),
        ..Store::new(dir)
    }
}

#[test]
fn a_reopened_profile_reads_the_replacement_and_can_sign_out_twice() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        assert!(store.get(Cloud, SERVER).await?.is_none());
        store.set(Cloud, SERVER, "first").await?;
        store
            .set(Cloud, " https://SERVER.test:443/ ", " λ\0 ")
            .await?;

        let reopened = reopen(&store, Path::new("mock/./profile-a/"));
        assert!(reopened.get(Cloud, SERVER).await?.as_deref() == Some(" λ\0 "));
        reopened.delete(Cloud, SERVER).await?;
        reopened.delete(Cloud, SERVER).await?;
        assert!(store.get(Cloud, SERVER).await?.is_none());
        Ok(())
    })
}

#[test]
fn a_queued_save_cannot_restore_credentials_after_a_later_sign_out() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        let session = store.clone();
        let busy = store.backend.lock().await;
        let mut save = pin!(session.set(Cloud, SERVER, "pending"));
        assert!(poll_once(save.as_mut()).await.is_none());
        drop(busy);

        let mut delete = pin!(store.delete(Cloud, SERVER));
        assert!(poll_once(delete.as_mut()).await.is_none());
        save.await?;
        delete.await?;
        assert!(store.get(Cloud, SERVER).await?.is_none());
        Ok(())
    })
}

#[test]
fn device_key_is_distinct_from_the_session_and_never_saved_to_an_http_origin() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        for origin in ["http://localhost", "http://127.0.0.1", "http://[::1]"] {
            assert!(store.set(Device, origin, "private").await.is_err());
        }
        assert_eq!(store.backend.lock().await.calls, 0);
        store.set(Device, SERVER, "private").await?;
        store.set(Cloud, SERVER, "session").await?;
        store.delete(Cloud, SERVER).await?;
        assert!(store.get(Device, SERVER).await?.as_deref() == Some("private"));
        store.delete(Device, SERVER).await?;
        assert!(store.get(Device, SERVER).await?.is_none());
        Ok(())
    })
}

#[test]
fn signing_out_is_scoped_to_one_profile_purpose_and_origin() -> Result<()> {
    block_on(async {
        let a = Store::new(Path::new(PROFILE));
        let b = reopen(&a, Path::new("mock/profile-b"));
        let origin = "https://localhost";
        let others = [
            (&b, Direct, origin, "other profile"),
            (&a, Cloud, origin, "other purpose"),
            (&a, Device, origin, "device identity"),
            (&a, Direct, SERVER, "other host"),
            (&a, Direct, "http://localhost:443", "other scheme"),
            (&a, Direct, "https://localhost:8443", "other port"),
        ];
        for (store, kind, origin, value) in others {
            store.set(kind, origin, value).await?;
        }
        a.set(Direct, origin, "remove only this").await?;
        a.delete(Direct, origin).await?;
        for (store, kind, origin, value) in others {
            assert!(store.get(kind, origin).await?.as_deref() == Some(value));
        }
        Ok(())
    })
}

#[test]
fn non_unicode_profile_names_cannot_alias_through_lossy_conversion() -> Result<()> {
    #[cfg(unix)]
    let [first, second] = {
        use std::{ffi::OsString, os::unix::ffi::OsStringExt};
        [0xff, 0xfe].map(|byte| OsString::from_vec(vec![byte]))
    };
    #[cfg(windows)]
    let [first, second] = {
        use std::{ffi::OsString, os::windows::ffi::OsStringExt};
        [0xd800, 0xd801].map(|unit| OsString::from_wide(&[unit]))
    };
    block_on(async {
        let a = Store::new(&Path::new(PROFILE).join(first));
        let b = reopen(&a, &Path::new(PROFILE).join(second));
        a.set(Direct, SERVER, "first").await?;
        assert!(b.get(Direct, SERVER).await?.is_none());
        Ok(())
    })
}

#[cfg(windows)]
#[test]
fn an_oversized_windows_replacement_preserves_the_existing_value() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        let fits = "λ".repeat(CRED_MAX_CREDENTIAL_BLOB_SIZE as usize / 2);
        store.set(Cloud, SERVER, &fits).await?;
        let oversized = format!("{fits}!");
        assert!(store.set(Cloud, SERVER, &oversized).await.is_err());
        assert!(store.get(Cloud, SERVER).await? == Some(fits));
        Ok(())
    })
}

#[test]
fn an_empty_profile_never_falls_back_to_shared_credentials() {
    block_on(async {
        let store = Store::new(Path::new(""));
        assert!(store.get(Cloud, SERVER).await.is_err());
        assert!(store.set(Direct, SERVER, "sample").await.is_err());
        assert!(store.delete(Cloud, SERVER).await.is_err());
        assert_eq!(store.backend.lock().await.calls, 0);
    });
}

#[test]
fn keys_hide_paths_origins_and_values_in_the_rust_alpha_namespace() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        store.set(Cloud, SERVER, "sample-value").await?;
        let backend = store.backend.lock().await;
        let key = backend.entries.keys().next().unwrap();
        assert!(key.service.starts_with("com.851labs.Codevisor.Rust.Alpha."));
        for private in ["profile-a", "server.test", "sample-value"] {
            assert!(!key.service.contains(private));
            assert!(!key.account.contains(private));
        }
        Ok(())
    })
}

#[test]
fn malformed_origins_fail_before_access_and_never_appear_in_errors() {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        for origin in [
            "",
            "private.test",
            "https://",
            "https://.",
            "https://*.private.test",
            "https://private..test",
            "https://%2A.private.test",
            "file://private.test",
            "ws://private.test",
            "https:private.test",
            "https:///private.test",
            "https://private.test:",
            "https://private.test:0",
            "https://private.test:65536",
            "https://@private.test",
            "https://user:secret@private.test",
            "https://private.test/?token=secret",
            "https://private.test?",
            "https://private.test#secret",
            "https://private.test/path",
            "https://private.test/secret/..",
            "https://private.test/%2e",
            "https://private.test\\",
            "https://pri\nvate.test",
            "https:private.test/path://other.test",
        ] {
            assert!(store.get(Direct, origin).await.is_err());
            assert!(store.delete(Direct, origin).await.is_err());
            let error = store.set(Direct, origin, "secret").await.unwrap_err();
            assert_redacted(error);
        }
        assert_eq!(store.backend.lock().await.calls, 0);
    });
}

#[test]
fn remote_http_cannot_read_or_persist_tokens_for_either_purpose() {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        for input in [
            "http://private.test",
            "http://192.0.2.1",
            "http://[2001:db8::1]",
            "http://localhost.private.test",
            "http://127.0.0.1.private.test",
        ] {
            for kind in [Cloud, Direct, Device] {
                assert!(store.get(kind, input).await.is_err());
                assert!(store.set(kind, input, "sample").await.is_err());
            }
        }
        assert_eq!(store.backend.lock().await.calls, 0);
    });
}

#[test]
fn local_development_endpoints_and_idns_use_canonical_origins() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        let local = "http://127.0.0.2:5555";
        assert!(store.get(Cloud, local).await.is_err());
        store.set(Direct, local, "local").await?;
        assert!(store.get(Direct, local).await?.as_deref() == Some("local"));
        for (input, equivalent) in [
            ("http://LOCALHOST:80", "http://localhost/"),
            ("http://127.0.0.1:5555/", "http://127.0.0.1:5555"),
            ("http://[0:0:0:0:0:0:0:1]:5555", "http://[::1]:5555"),
            ("https://bücher.test/", "https://xn--bcher-kva.test"),
        ] {
            store.set(Cloud, input, "value").await?;
            assert!(store.get(Cloud, equivalent).await?.as_deref() == Some("value"));
            store.delete(Cloud, equivalent).await?;
        }
        Ok(())
    })
}

#[test]
fn native_failures_are_never_treated_as_success_or_missing_credentials() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        let origin = "https://private.test";
        store.set(Cloud, origin, "original").await?;
        store.backend.lock().await.failure = Some(Failure::Unavailable);
        assert_redacted(store.get(Cloud, origin).await.unwrap_err());
        store.backend.lock().await.failure = Some(Failure::Missing);
        assert_redacted(store.set(Cloud, origin, "secret").await.unwrap_err());
        store.backend.lock().await.failure = Some(Failure::Unavailable);
        assert_redacted(store.delete(Cloud, origin).await.unwrap_err());
        assert!(store.get(Cloud, origin).await?.as_deref() == Some("original"));
        Ok(())
    })
}

#[test]
fn a_corrupt_value_fails_without_exposing_its_bytes() -> Result<()> {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        store.set(Direct, SERVER, "secret").await?;
        let mut backend = store.backend.lock().await;
        backend.entries.values_mut().next().unwrap().push(0xff);
        drop(backend);
        assert_redacted(store.get(Direct, SERVER).await.unwrap_err());
        Ok(())
    })
}

fn assert_redacted(error: anyhow::Error) {
    let report = format!("{error:#} {error:?} {error:#?}");
    for private in ["secret", "private.test", "profile-a"] {
        assert!(!report.contains(private));
    }
    let bytes = b"secret".map(|byte| byte.to_string()).join(",");
    assert!(!report.replace(char::is_whitespace, "").contains(&bytes));
}

#[cfg(target_os = "macos")]
#[test]
fn temporary_profile_credentials_are_restored_and_removed_across_system_aliases() -> Result<()> {
    block_on(async {
        for alias in ["var", "tmp"] {
            let path = Path::new("/").join(alias).join("test-profile");
            let original = Store::new(&path);
            original.set(Direct, SERVER, "old").await?;
            let canonical = Path::new("/private").join(alias).join("test-profile");
            let current = reopen(&original, &canonical);
            assert_eq!(current.get(Direct, SERVER).await?.as_deref(), Some("old"));
            current.set(Direct, SERVER, "replacement").await?;
            assert_eq!(
                current.get(Direct, SERVER).await?.as_deref(),
                Some("replacement")
            );
            current.delete(Direct, SERVER).await?;
            assert!(original.get(Direct, SERVER).await?.is_none());
            assert!(current.get(Direct, SERVER).await?.is_none());
        }
        Ok(())
    })
}

#[test]
fn saved_preview_keys_are_private_to_one_profile_and_independent_of_login() {
    block_on(async {
        let store = Store::new(Path::new(PROFILE));
        let mut other = Store::new(Path::new("mock/profile-b"));
        assert!(store.profile.previews().unwrap().preview());
        assert!(!store.profile.key(Cloud, SERVER).unwrap().preview());
        other.backend = store.backend.clone();
        store.set(Cloud, SERVER, "account").await.unwrap();
        assert!(
            store
                .preview_cipher(|| anyhow::bail!("read only"))
                .await
                .is_err()
        );
        let mut recorded = false;
        let cipher = store
            .preview_cipher(|| {
                recorded = true;
                Ok(())
            })
            .await
            .unwrap();
        assert!(recorded);
        let text = b"Only a rendered excerpt".to_vec();
        let sealed = cipher.seal(text.clone()).unwrap();
        assert_ne!(sealed, cipher.seal(text.clone()).unwrap());
        assert!(!sealed.windows(text.len()).any(|window| window == text));
        let reopened = store
            .preview_cipher(|| panic!("An existing key needs no new marker"))
            .await
            .unwrap();
        assert_eq!(*reopened.open(sealed.clone()).unwrap(), text);
        let mut corrupt = sealed.clone();
        corrupt[0] ^= 1;
        assert!(reopened.open(corrupt).is_err());
        assert!(reopened.open(vec![1; 4]).is_err());
        assert!(
            other
                .preview_cipher(|| Ok(()))
                .await
                .unwrap()
                .open(sealed.clone())
                .is_err()
        );
        store.delete_preview_key().await.unwrap();
        store.delete_preview_key().await.unwrap();
        assert!(
            store
                .preview_cipher(|| Ok(()))
                .await
                .unwrap()
                .open(sealed)
                .is_err()
        );
        assert_eq!(
            store.get(Cloud, SERVER).await.unwrap().as_deref(),
            Some("account")
        );
    });
}
