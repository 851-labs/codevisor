use std::ops::Range;

pub use desktop_syntax_grammars::NOTICES;

pub const FOREGROUND: u32 = 1 << 24;
pub const BOLD: u32 = 1 << 25;
pub const ITALIC: u32 = 1 << 26;
pub const MAX_BYTES: usize = 512 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Span {
    pub range: Range<usize>,
    pub light: u32,
    pub dark: u32,
}

unsafe extern "C" {
    fn codevisor_syntax_supported(name: *const u8, length: u64) -> u64;
    fn codevisor_fence_supported(label: *const u8, length: u64) -> u64;
    fn codevisor_fence_ink(
        label: *const u8,
        length: u64,
        source: *const u8,
        bytes: u64,
        out: *mut u32,
        words: u64,
    ) -> u64;
    fn codevisor_source_ink(
        name: *const u8,
        length: u64,
        source: *const u8,
        bytes: u64,
        out: *mut u32,
        words: u64,
    ) -> u64;
}

pub fn supports(name: &str) -> bool {
    unsafe { codevisor_syntax_supported(name.as_ptr(), name.len() as u64) == 1 }
}

pub fn supports_code(label: &str) -> bool {
    unsafe { codevisor_fence_supported(label.as_ptr(), label.len() as u64) == 1 }
}

pub fn highlight(name: &str, text: &str) -> Option<Vec<Span>> {
    paint(name, text, supports, codevisor_source_ink)
}

pub fn highlight_code(label: &str, text: &str) -> Option<Vec<Span>> {
    paint(label, text, supports_code, codevisor_fence_ink)
}

type Highlighter = unsafe extern "C" fn(*const u8, u64, *const u8, u64, *mut u32, u64) -> u64;

fn paint(
    name: &str,
    text: &str,
    supported: fn(&str) -> bool,
    ink: Highlighter,
) -> Option<Vec<Span>> {
    if text.len() > MAX_BYTES || !supported(name) {
        return None;
    }
    if text.is_empty() {
        return Some(Vec::new());
    }
    let mut words = vec![0; 4 * text.len().min(262144)];
    let count = unsafe {
        ink(
            name.as_ptr(),
            name.len() as u64,
            text.as_ptr(),
            text.len() as u64,
            words.as_mut_ptr(),
            words.len() as u64,
        )
    };
    decode(text, words.get(..usize::try_from(count).ok()?)?)
}

fn decode(text: &str, words: &[u32]) -> Option<Vec<Span>> {
    let (rows, rest) = words.as_chunks::<4>();
    if !rest.is_empty() {
        return None;
    }
    let mut end = 0;
    let mut spans = Vec::with_capacity(rows.len());
    for &[start, stop, light, dark] in rows {
        let range = start as usize..stop as usize;
        if range.start < end || range.is_empty() || text.get(range.clone()).is_none() {
            return None;
        }
        end = range.end;
        spans.push(Span { range, light, dark });
    }
    Some(spans)
}

#[cfg(test)]
mod tests;
