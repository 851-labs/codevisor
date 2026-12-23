use chrono::DateTime;
use uuid::Uuid;

// The same lexical positions are used for bot workspaces and custom sections.
// See packages/api/src/workspace-position.ts.
const MAX_EPOCH: i64 = 0xffff_ffff_ffff;

pub(crate) fn valid(position: &str) -> bool {
    (13..=1024).contains(&position.len())
        && !position.ends_with('0')
        && position
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn initial(created_at: &str, id: &str) -> String {
    let epoch = DateTime::parse_from_rfc3339(created_at)
        .map(|date| date.timestamp_millis())
        .unwrap_or_default()
        .clamp(0, MAX_EPOCH - 1);
    format!("{:012x}{}", MAX_EPOCH - epoch, suffix(id))
}

pub(crate) fn between(lower: Option<&str>, upper: Option<&str>, id: &str) -> Option<String> {
    if !lower.is_none_or(valid)
        || !upper.is_none_or(valid)
        || lower.zip(upper).is_some_and(|(a, b)| a >= b)
    {
        return None;
    }

    let start = lower
        .or_else(|| upper.map(|s| &s[..12]))
        .unwrap_or("ffffffffffff");
    let mut end = upper;
    let mut result = String::new();
    for index in 0..980 {
        let low = digit(start, index).unwrap_or(0);
        let high = end.and_then(|s| digit(s, index)).unwrap_or(16);
        if high > low + 1 {
            result.push(char::from_digit((high + low) / 2, 16)?);
            result.push_str(&suffix(id));
            return valid(&result).then_some(result);
        }
        result.push(char::from_digit(low, 16)?);
        if low < high {
            end = None;
        }
    }
    None
}

fn digit(value: &str, index: usize) -> Option<u32> {
    (*value.as_bytes().get(index)? as char).to_digit(16)
}

fn suffix(id: &str) -> String {
    if let Ok(uuid) = Uuid::parse_str(id) {
        return format!("8{}8", uuid.simple());
    }

    use std::fmt::Write;
    let mut encoded = String::from("9");
    for b in id.bytes() {
        let _ = write!(encoded, "{b:02x}");
    }
    encoded.push('8');
    encoded
}
