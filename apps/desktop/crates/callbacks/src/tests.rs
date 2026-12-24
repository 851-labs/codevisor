use super::*;
use std::{ffi::OsString, path::Path};

#[cfg(unix)]
const ROOT: &str = "/worktrees/alpha";
#[cfg(windows)]
const ROOT: &str = r"C:\worktrees\alpha";
#[cfg(unix)]
pub(super) const PROFILE: &str = "/profiles/test";
#[cfg(windows)]
pub(super) const PROFILE: &str = r"C:\profiles\test";

pub(super) fn bundled() -> Callbacks {
    Callbacks::packaged(Path::new(PROFILE), false).unwrap()
}

#[test]
fn worktree_scheme_matches_the_rust_launcher_and_never_falls_back_to_the_bundle() {
    let root = Path::new(ROOT);
    #[cfg(unix)]
    let (directory, scheme) = ("bb161eb8f869", "codevisor-dev-a0b11d4aa5");
    #[cfg(windows)]
    let (directory, scheme) = ("831567e373e4", "codevisor-dev-3c1309cd77");
    let profile = root.join("tmp").join("desktop").join(directory);
    let target = Callbacks::worktree(root, &profile).unwrap();
    assert_eq!(target.scheme(), scheme);
    assert_eq!(bundled().scheme(), "codevisor-dev-d45f39c0ae");
    assert!(
        target
            .classify("codevisor-dev-d45f39c0ae://signed-in")
            .is_none()
    );
    assert!(Callbacks::worktree(Path::new("alpha"), Path::new(PROFILE)).is_err());
    assert!(Callbacks::worktree(&root.join("bad\0root"), &profile).is_err());
    for invalid in [
        Path::new("relative").to_owned(),
        profile.join("bad\0profile"),
        profile.join("..").join("other"),
    ] {
        assert!(Callbacks::worktree(root, &invalid).is_err());
        assert!(Callbacks::bundled(&invalid).is_err());
    }
}

#[test]
fn custom_profiles_have_distinct_launcher_schemes_and_reject_each_others_returns() {
    let root = Path::new(ROOT);
    let profile = Path::new(PROFILE);
    let first = Callbacks::worktree(root, profile).unwrap();
    #[cfg(unix)]
    assert_eq!(first.scheme(), "codevisor-dev-2ee9b2ab6f");
    #[cfg(windows)]
    assert_eq!(first.scheme(), "codevisor-dev-95a1deec24");
    let url = format!("{}://signed-in", first.scheme());
    assert_eq!(first.classify(&url), Some(Kind::SignedIn));
    for other in [
        Callbacks::worktree(root, &profile.with_file_name("second")).unwrap(),
        Callbacks::worktree(&root.with_file_name("beta"), profile).unwrap(),
        bundled(),
    ] {
        assert!(other.classify(&url).is_none());
    }
}

#[test]
fn packaged_overrides_cannot_claim_the_default_or_another_profiles_links() {
    let path = Path::new(PROFILE);
    let target = Callbacks::packaged(path, true).unwrap();
    let url = format!("{}://cloud-auth?ott=fixture", target.scheme());
    let reopened = Callbacks::packaged(path, true).unwrap();
    assert_eq!(reopened.classify(&url), Some(Kind::CloudAuth));
    for other in [
        bundled(),
        Callbacks::packaged(&path.with_file_name("other"), true).unwrap(),
        Callbacks::worktree(Path::new(ROOT), path).unwrap(),
    ] {
        assert_eq!(other.classify(&url), None);
        assert_eq!(
            target.classify(&format!("{}://signed-in", other.scheme())),
            None
        );
    }
}

#[test]
#[cfg(debug_assertions)]
fn debug_profile_rejects_packaged_alpha_returns() {
    let target = Callbacks::bundled(Path::new(PROFILE)).unwrap();
    assert_eq!(target.classify(&format!("{BUNDLE}://signed-in")), None);
    assert_eq!(
        target.classify(&format!("{}://signed-in", target.scheme())),
        Some(Kind::SignedIn)
    );
}

#[test]
fn macos_requires_the_declared_scheme_for_the_selected_profile() {
    let root = Path::new(ROOT);
    let path = Path::new(PROFILE);
    let target = Callbacks::worktree(root, path).unwrap();
    let other = Callbacks::worktree(root, &path.with_file_name("other")).unwrap();
    let scheme = target.scheme();
    #[cfg(debug_assertions)]
    assert_eq!(macos_scheme(BUNDLE, None, false), None);
    #[cfg(not(debug_assertions))]
    assert_eq!(macos_scheme(BUNDLE, None, false), Some(BUNDLE));
    assert_eq!(macos_scheme(BUNDLE, None, true), None);
    assert_eq!(macos_scheme(BUNDLE, Some(BUNDLE), false), None);
    assert_eq!(macos_scheme(scheme, Some(scheme), true), Some(scheme));
    assert_eq!(macos_scheme(scheme, Some(other.scheme()), true), None);
    assert_eq!(macos_scheme(scheme, None, false), None);
    assert_eq!(macos_scheme("codevisor", Some("codevisor"), false), None);
}

#[test]
fn launch_requires_the_registered_arguments_and_only_a_rust_scheme() {
    let profile = "0123456789abcdef0123456789abcdef";
    let link = "codevisor-dev-d45f39c0ae://cloud-auth?ott=fixture";
    let parse = |args: &[&str]| Launch::parse(args.iter().map(OsString::from));
    assert!(parse(&[]).unwrap().is_none());
    assert!(parse(&["--connect"]).unwrap().is_none());
    assert!(parse(&[FLAG, BUNDLE, profile, link]).unwrap().is_some());
    for args in [
        vec![FLAG],
        vec![FLAG, BUNDLE, profile],
        vec![FLAG, BUNDLE, profile, link, "--extra"],
        vec![FLAG, BUNDLE, "../another", link],
        vec![
            FLAG,
            BUNDLE,
            profile,
            "codevisor-dev-aaaaaaaaaa://signed-in",
        ],
        vec![
            FLAG,
            BUNDLE,
            profile,
            "https://example.invalid/device?user_code=example",
        ],
    ] {
        assert!(parse(&args).is_err());
    }
    for scheme in [
        "codevisor",
        "codevisor-dev",
        "codevisor-dev-012345678",
        "codevisor-dev-01234567890",
        "codevisor-dev-012345678G",
        "codevisor-dev-012345678A",
        "codevisor-dev-0123456789/extra",
    ] {
        let url = format!("{scheme}://cloud-auth?ott=private-fixture");
        let app_scheme = matches!(scheme, "codevisor" | "codevisor-dev");
        assert_eq!(
            classify(&url, scheme),
            app_scheme.then_some(Kind::CloudAuth)
        );
        let Err(error) = parse(&[FLAG, scheme, profile, &url]) else {
            panic!()
        };
        assert!(!format!("{error:?}").contains("private-fixture"));
    }
}

#[test]
fn cloud_auth_accepts_one_bounded_ascii_value_or_a_known_error() {
    let target = bundled();
    let classify = |tail: &str| target.classify(&format!("{BUNDLE}://{tail}"));
    for query in [
        "ott=a%2Bb%3Dc",
        "error=sign_in_failed",
        "error=link_failed",
        "error=session_expired",
    ] {
        assert_eq!(
            classify(&format!("cloud-auth?{query}")),
            Some(Kind::CloudAuth)
        );
    }
    let full = format!("cloud-auth/?ott={}", "%41".repeat(8192));
    assert_eq!(classify(&full), Some(Kind::CloudAuth));
    assert_eq!(classify(&(full + "a")), None);
    for tail in [
        "cloud-auth",
        "cloud-auth?ott=",
        "cloud-auth?token=x",
        "cloud-auth?ott=a&ott=b",
        "cloud-auth?ott=a&error=link_failed",
        "cloud-auth?error=",
        "cloud-auth?ott=a&",
        "cloud-auth?ott=%0a",
        "cloud-auth?ott=%",
        "cloud-auth?ott=%2",
        "cloud-auth?ott=%zz",
        "cloud-auth?ott=%ff",
        "cloud-auth?ott=+abc",
        "cloud-auth?ott=x%20",
        "cloud-auth?ott=x#fragment",
        "cloud-auth?ott=x\n",
        "clou\td-auth?ott=x",
        "user@cloud-auth?ott=x",
        "@cloud-auth?ott=x",
        "cloud-auth:443?ott=x",
        "cloud-auth.evil?ott=x",
        "cloud-auth/path/..?ott=x",
        "cloud-auth//?ott=x",
        "cloud-auth?ott=x\" --other",
        "signed-in?ott=x",
        "signed-in#x",
        "device?user_code=x",
    ] {
        assert_eq!(classify(tail), None);
    }
    assert_eq!(classify("signed-in"), Some(Kind::SignedIn));
}

#[test]
fn plugin_return_state_binds_the_flow_to_the_callback_scheme() {
    let target = bundled();
    let classify = |query: &str| target.classify(&format!("{BUNDLE}://plugin-oauth?{query}"));
    let state = "state=0123456789abcdef.codevisor-dev-d45f39c0ae.test_a-b";
    assert_eq!(
        classify(&format!("code=a%2Bb&{state}")),
        Some(Kind::PluginOAuth)
    );
    assert_eq!(
        classify(&format!(
            "{state}&error=denied&error_description=Not+allowed"
        )),
        Some(Kind::PluginOAuth)
    );
    for query in [
        format!("{state}&code=x&code=y"),
        format!("{state}&code=x&error=denied"),
        format!("{state}&code=&code=x"),
        format!("{state}&code=x&{state}"),
        format!("{state}&code=x&unknown=y"),
        format!("{state}&error=denied&error_description=%00"),
        format!("{state}&code=x&error_description=unexpected"),
        format!("{state}.extra&code=x"),
        format!(
            "{}&code=x",
            state.replace(BUNDLE, "codevisor-dev-1111111111")
        ),
        format!("{}&code=x", state.replace("test_a-b", "short")),
        "code=x".to_string(),
        state.to_string(),
    ] {
        assert_eq!(classify(&query), None);
    }
}
