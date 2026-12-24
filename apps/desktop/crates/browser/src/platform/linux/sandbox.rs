use std::{env, fs, io, num::NonZeroU32, path::Path};

pub(super) fn available() -> bool {
    if env::var_os("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS").is_some()
        || env::var_os("container").is_some()
        || [
            "/.dockerenv",
            "/run/.containerenv",
            "/run/systemd/container",
        ]
        .into_iter()
        .any(|path| Path::new(path).try_exists().unwrap_or(true))
    {
        return false;
    }

    fs::read_to_string("/proc/self/status").is_ok_and(|status| unrestricted(&status))
        && fs::read_to_string("/proc/sys/user/max_user_namespaces")
            .is_ok_and(|limit| limit.trim().parse::<NonZeroU32>().is_ok())
        && optional_setting("/proc/sys/kernel/unprivileged_userns_clone", "1")
        && optional_setting(
            "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
            "0",
        )
}

fn unrestricted(status: &str) -> bool {
    let field = |name: &str| {
        status
            .lines()
            .find_map(|line| line.strip_prefix(name))
            .map(str::trim)
    };
    let Some(uids) = field("Uid:") else {
        return false;
    };
    let mut uids = uids.split_ascii_whitespace();
    let non_root = |id: &str| id.parse::<NonZeroU32>().is_ok();
    uids.next().is_some_and(non_root)
        && uids.next().is_some_and(non_root)
        && field("Seccomp:") == Some("0")
}

fn optional_setting(path: &str, required: &str) -> bool {
    match fs::read_to_string(path) {
        Ok(value) => value.trim() == required,
        Err(error) => error.kind() == io::ErrorKind::NotFound,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_require_a_non_root_process_without_seccomp_restrictions() {
        assert!(unrestricted(
            "Uid:\t1000\t1000\t1000\t1000\nSeccomp:\t0\nSeccomp_filters:\t0\n"
        ));
        for status in [
            "Uid:\t0\t0\t0\t0\nSeccomp:\t2\n",
            "Uid:\t0\t1000\t1000\t1000\nSeccomp:\t0\n",
            "Uid:\t1000\t0\t0\t0\nSeccomp:\t0\n",
            "Uid:\t1000\t1000\t1000\t1000\nSeccomp:\t2\n",
            "Uid:\t1000\t1000\t1000\t1000\nSeccomp_filters:\t0\n",
            "Uid:\t1000\nSeccomp:\t0\n",
            "Seccomp:\t0\n",
        ] {
            assert!(!unrestricted(status), "{status}");
        }
    }
}
