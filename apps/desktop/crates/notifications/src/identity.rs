use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(super) struct Profile {
    pub directory: PathBuf,
    pub id: ProfileId,
}

impl Profile {
    pub fn new(directory: &Path) -> Self {
        let directory: PathBuf = directory.components().collect();
        let id = ProfileId(fnv1a128(
            FNV_OFFSET,
            directory.as_os_str().as_encoded_bytes(),
        ));
        Self { directory, id }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ProfileId(u128);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ChatKey {
    pub machine: u128,
    session: Uuid,
}

impl ProfileId {
    pub const APP_PREFIX: &'static str = "com.851labs.Codevisor.Rust.";

    pub fn token(self) -> String {
        format!("p{:032x}", self.0)
    }

    pub fn app_id(self) -> String {
        format!("{}{}", Self::APP_PREFIX, self.token())
    }

    pub fn chat(self, server_id: &str, session_id: &str) -> Option<ChatKey> {
        if server_id.trim().is_empty() || server_id.contains('\0') {
            return None;
        }
        Some(ChatKey {
            machine: fnv1a128(fnv1a128(self.0, &[0]), server_id.as_bytes()),
            session: Uuid::try_parse(session_id).ok()?,
        })
    }
}

impl ChatKey {
    pub fn id(self) -> String {
        format!("{:032x}", fnv1a128(self.machine, self.session.as_bytes()))
    }
}

const FNV_OFFSET: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
const FNV_PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;

fn fnv1a128(seed: u128, bytes: &[u8]) -> u128 {
    bytes.iter().fold(seed, |hash, byte| {
        (hash ^ u128::from(*byte)).wrapping_mul(FNV_PRIME)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_id_keeps_the_persisted_namespace_across_versions() {
        let profile = Profile::new(Path::new("a")).id;
        assert_eq!(
            profile.app_id(),
            "com.851labs.Codevisor.Rust.pd228cb696f1a8caf78912b704e4a8964"
        );
    }

    #[test]
    fn native_ids_separate_full_profile_paths_machines_and_sessions() {
        let session = "4d875277-c3ce-427d-bfd4-7cffdb7d83c9";
        let server = r"machine/ß\test";
        let first = Profile::new(Path::new("worktree-a/profile")).id;
        let second = Profile::new(Path::new("worktree-b/profile")).id;
        let relaunched = Profile::new(Path::new("worktree-a/./profile/")).id;
        let chat = first.chat(server, session).unwrap();
        let id = chat.id();
        assert_eq!(first.app_id(), relaunched.app_id());
        assert_ne!(first.app_id(), second.app_id());
        assert!(first.app_id().starts_with("com.851labs.Codevisor.Rust.p"));
        assert!(!first.app_id().contains("worktree-a"));
        assert_eq!(
            id,
            relaunched
                .chat(server, &session.to_uppercase())
                .unwrap()
                .id()
        );
        assert_ne!(id, second.chat(server, session).unwrap().id());
        assert_ne!(id, first.chat(r"machine\ß/test", session).unwrap().id());
        assert_ne!(
            id,
            first.chat(server, &Uuid::nil().to_string()).unwrap().id()
        );
        assert_eq!(id.len(), 32);
        assert!(id.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }

    #[test]
    fn profile_and_machine_boundaries_are_unambiguous() {
        let session = Uuid::nil().to_string();
        let first = Profile::new(Path::new("root/profile")).id;
        let second = Profile::new(Path::new("root/profile-a")).id;
        assert_ne!(first.chat("-ab", &session), second.chat("b", &session));
    }

    #[cfg(unix)]
    #[test]
    fn different_non_utf8_profile_names_cannot_collapse_to_one_display_string() {
        use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
        let profile = |bytes: &[u8]| Profile::new(Path::new(OsStr::from_bytes(bytes))).id;
        assert_ne!(profile(b"/profiles/\x80"), profile(b"/profiles/\x81"));
    }
}
