use crate::sandbox::{Power, Sandbox, State};

impl Sandbox {
    pub(crate) fn wake_failure(&self) -> Option<String> {
        if self.state != State::Ready
            || self.power != Some(Power::Paused)
            || self.replacing_device.is_some()
        {
            return None;
        }
        let line = display_line(self.error.as_deref()?)?;
        let reason = line.trim();
        (!reason.is_empty()).then(|| reason.to_owned())
    }
}

pub(crate) fn safe_line(raw: &str) -> String {
    display_line(raw).unwrap_or_else(|| "[redacted]".into())
}

fn display_line(raw: &str) -> Option<String> {
    let line: String = raw
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    let lower = line.to_ascii_lowercase();
    const SENSITIVE: &[&str] = &[
        "bearer",
        "authorization",
        "password",
        "api_key",
        "api-key",
        "apikey",
        "token",
        "invite",
        "secret",
        "private key",
        "cookie:",
        "signature=",
        "access_key",
        "cvi1.",
    ];
    if SENSITIVE.iter().any(|s| lower.contains(s))
        || (lower.contains("://") && lower.contains(['@', '?', '#']))
    {
        return None;
    }
    Some(line.chars().take(500).collect())
}

#[test]
fn setup_and_sandbox_diagnostics_are_filtered_as_displayed() {
    assert_eq!(safe_line("Ready\n\u{202e}"), "Ready");
    assert_eq!(safe_line("Tok\u{202e}en=mock"), "[redacted]");
    assert_eq!(safe_line("cv\ti1.mock"), "[redacted]");
    assert_eq!(safe_line("https://mock.invalid/?id=x"), "[redacted]");
    assert_eq!(safe_line(&"🏁".repeat(510)).chars().count(), 500);
}
