use chrono::{DateTime, Utc};
use gpui_kit_assets::IconName as I;

pub(super) fn task_icon(kind: Option<&str>) -> I {
    match kind.unwrap_or_default() {
        "shell" | "local_bash" => I::Terminal,
        "monitor" | "monitor_mcp" => I::Eye,
        "subagent" | "local_agent" | "remote_agent" | "in_process_teammate" => I::Sparkles,
        "workflow" | "local_workflow" => I::Workflow,
        _ => I::Settings,
    }
}

pub(super) fn status_title(status: &str) -> String {
    let mut chars = status.chars();
    let Some(first) = chars.next() else {
        return String::new();
    };
    format!("{}{}", first.to_uppercase(), chars.as_str())
}

pub(super) fn elapsed(start: &str, now: DateTime<Utc>) -> Option<String> {
    let start = start.parse::<DateTime<Utc>>().ok()?;
    let seconds = (now - start).num_seconds().max(0);
    let minutes = seconds / 60;
    Some(match minutes {
        0 => format!("{seconds}s"),
        1..60 => format!("{minutes}m"),
        _ if minutes % 60 == 0 => format!("{}h", minutes / 60),
        _ => format!("{}h {}m", minutes / 60, minutes % 60),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elapsed_uses_whole_units_and_handles_clock_skew() {
        let start = "2025-01-01T01:00:00+01:00";
        let at = start.parse::<DateTime<Utc>>().unwrap();
        for (offset, expected) in [
            (-1, "0s"),
            (59, "59s"),
            (60, "1m"),
            (3599, "59m"),
            (3600, "1h"),
            (3660, "1h 1m"),
        ] {
            assert_eq!(
                elapsed(start, at + chrono::Duration::seconds(offset)).as_deref(),
                Some(expected)
            );
        }
        assert!(elapsed("unknown", at).is_none());
    }
}
