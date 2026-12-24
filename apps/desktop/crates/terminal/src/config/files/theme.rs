use crate::settings::{entries, unquote};

const MAX_NAME_BYTES: usize = 255;

pub(super) fn selected(sources: &[String], is_dark: bool) -> Option<&str> {
    let value = sources
        .iter()
        .flat_map(|source| entries(source))
        .rev()
        .find_map(|(key, value)| (key == "theme").then_some(value))?;
    let Some((first, second)) = value.split_once(',') else {
        return name(value);
    };
    let (light, dark) = match (variant(first)?, variant(second)?) {
        (("light", light), ("dark", dark)) | (("dark", dark), ("light", light)) => (light, dark),
        _ => return None,
    };
    Some(if is_dark { dark } else { light })
}

fn variant(value: &str) -> Option<(&str, &str)> {
    let (appearance, value) = value.split_once(':')?;
    Some((appearance.trim(), name(unquote(value.trim()))?))
}

fn name(name: &str) -> Option<&str> {
    if name.is_empty()
        || name.len() > MAX_NAME_BYTES
        || name.starts_with(['.', ' '])
        || name.ends_with(['.', ' '])
        || name.contains(['/', '\\', ':', ',', '"', '<', '>', '|', '?', '*'])
        || name.chars().any(char::is_control)
        || device_name(name)
    {
        return None;
    }
    Some(name)
}

fn device_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    stem.strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}
