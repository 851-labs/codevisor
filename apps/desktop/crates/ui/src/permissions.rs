use gpui::App;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PermissionLink {
    pub title: &'static str,
    url: &'static str,
}

pub const ACCESSIBILITY: PermissionLink = PermissionLink {
    title: "Accessibility",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

pub const SCREEN_RECORDING: PermissionLink = PermissionLink {
    title: "Screen Recording",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};

pub const FULL_DISK: PermissionLink = PermissionLink {
    title: "Full Disk Access",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
};

pub const MICROPHONE: PermissionLink = PermissionLink {
    title: "Microphone",
    url: "ms-settings:privacy-microphone",
};

pub const LOCAL_NETWORK: PermissionLink = PermissionLink {
    title: "Local Network",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork",
};

impl PermissionLink {
    pub fn open(self, cx: &mut App) {
        cx.open_url(self.url);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ComputerUseHost {
    LocalMac,
    RemoteMac,
    Other,
}

impl ComputerUseHost {
    pub fn resolve(platform: Option<&str>, remote: bool, viewer_is_mac: bool) -> Self {
        match platform {
            Some("darwin") if viewer_is_mac && !remote => Self::LocalMac,
            Some("darwin") => Self::RemoteMac,
            _ => Self::Other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ComputerUseHost::{self, *};

    #[test]
    fn only_a_mac_viewing_its_local_mac_host_can_open_privacy_links() {
        for remote in [false, true] {
            for mac in [false, true] {
                assert_eq!(
                    ComputerUseHost::resolve(Some("darwin"), remote, mac),
                    if mac && !remote { LocalMac } else { RemoteMac }
                );
                for platform in [None, Some("linux"), Some("win32"), Some("")] {
                    assert_eq!(ComputerUseHost::resolve(platform, remote, mac), Other);
                }
            }
        }
    }
}
