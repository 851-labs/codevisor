pub const FALLBACK: &str = "download";
pub const MAX_SUGGESTION_BYTES: usize = 220;

const MAX_COMPONENT_BYTES: usize = 255;
const FORBIDDEN: [char; 7] = [':', '*', '?', '"', '<', '>', '|'];

#[derive(Clone, Copy)]
pub enum Source {
    Attachment,
    Browser,
}

pub fn suggested(value: &str, source: Source) -> String {
    let leaf = value.rsplit(['/', '\\']).next().unwrap_or_default();
    if leaf.chars().any(unsafe_char) {
        return FALLBACK.into();
    }
    let leaf = leaf.trim_start().trim_end_matches(trailing_punctuation);
    if leaf.is_empty() || leaf.len() > MAX_SUGGESTION_BYTES {
        return FALLBACK.into();
    }

    let replacement = match source {
        Source::Attachment => "_",
        Source::Browser if leaf.contains(['\u{200c}', '\u{200d}']) => return FALLBACK.into(),
        Source::Browser => "-",
    };
    let mut name = leaf.replace(FORBIDDEN, replacement);
    if reserved(&name) {
        name = format!("{FALLBACK}-{name}");
    } else if matches!(source, Source::Browser) && name.starts_with('.') {
        name.insert_str(0, FALLBACK);
    }
    if name.len() > MAX_SUGGESTION_BYTES {
        return FALLBACK.into();
    }
    name
}

pub fn is_portable_component(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_COMPONENT_BYTES
        && !name.ends_with(trailing_punctuation)
        && !name.contains(['/', '\\'])
        && !name.contains(FORBIDDEN)
        && !name.chars().any(unsafe_char)
        && !reserved(name.trim_start())
}

fn trailing_punctuation(c: char) -> bool {
    c == '.' || c.is_whitespace()
}

fn unsafe_char(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{00ad}' | '\u{061c}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
                | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'
        )
}

fn reserved(name: &str) -> bool {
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
        .is_some_and(|n| matches!(n.as_bytes(), [b'0'..=b'9']) || matches!(n, "¹" | "²" | "³"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_sources_produce_one_portable_leaf_even_when_sanitized_twice() {
        for (value, expected) in [
            (r"\\host\share/sub\ résumé.pdf . .", "résumé.pdf"),
            ("a/.. .", "download"),
            ("folder/", "download"),
            ("report\u{061c}.txt", "download"),
            ("report\u{2067}txt.exe", "download"),
            ("a\0b", "download"),
            (" \u{a0}con .tar.gz", "download-con .tar.gz"),
            ("conout$.txt", "download-conout$.txt"),
            ("lPt³.log", "download-lPt³.log"),
            ("COM0", "download-COM0"),
            ("COM10", "COM10"),
        ] {
            for source in [Source::Attachment, Source::Browser] {
                let name = suggested(value, source);
                assert_eq!(name, expected, "{value:?}");
                assert!(is_portable_component(&name));
                assert_eq!(suggested(&name, source), expected);
            }
        }
    }

    #[test]
    fn size_limit_includes_prefixes_and_never_splits_a_grapheme() {
        let exact = format!("{}👩‍💻.png", "a".repeat(205));
        assert_eq!(suggested(&exact, Source::Attachment), exact);
        for value in [
            format!("{}e\u{301}", "a".repeat(219)),
            format!("{}👩‍💻", "a".repeat(215)),
            format!("NUL.{}", "a".repeat(216)),
        ] {
            assert_eq!(suggested(&value, Source::Attachment), "download");
        }
        let hidden = format!(".{}", "a".repeat(219));
        assert_eq!(suggested(&hidden, Source::Browser), "download");
    }
}
