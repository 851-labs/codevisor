//! How the other computer names this one in its menu bar, and to whoever it takes over from.
use std::sync::OnceLock;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::process::Command;

const LONGEST: usize = 64;

pub fn name() -> &'static str {
    static NAME: OnceLock<String> = OnceLock::new();
    NAME.get_or_init(|| presentable(&given()).unwrap_or_else(|| "Codevisor".into()))
}

#[cfg(target_os = "macos")]
fn given() -> String {
    // The name in Sharing settings, which the host name only resembles.
    let said = Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output();
    said.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}

#[cfg(target_os = "linux")]
fn given() -> String {
    // A desktop can give the computer a name that isn't a host name.
    let said = Command::new("hostnamectl").args(["--pretty"]).output();
    let pretty = said.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    if !pretty.trim().is_empty() {
        return pretty;
    }
    std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn given() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

fn presentable(given: &str) -> Option<String> {
    let shown = given.chars().filter(|c| !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}'));
    let name: String = shown.collect::<String>().trim().chars().take(LONGEST).collect();
    (!name.is_empty()).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_has_no_line_breaks_and_ends_somewhere() {
        assert_eq!(presentable(" Lena's Mac\n").as_deref(), Some("Lena's Mac"));
        assert_eq!(presentable("a\u{2028}b\tc").as_deref(), Some("abc"));
        assert_eq!(presentable("\n \n"), None);
        assert_eq!(presentable(&"ö".repeat(90)).unwrap().chars().count(), LONGEST);
        assert!(!name().is_empty());
    }
}
