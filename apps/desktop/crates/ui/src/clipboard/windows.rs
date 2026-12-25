use super::{App, Task, Weak, Window};
use windows_sys::Win32::System::{
    DataExchange::{
        CloseClipboard, CountClipboardFormats, EnumClipboardFormats, GetClipboardData,
        GetClipboardFormatNameW, GetClipboardSequenceNumber, OpenClipboard,
    },
    Memory::{GlobalLock, GlobalSize, GlobalUnlock},
    Ole::{CF_LOCALE, CF_OEMTEXT, CF_TEXT, CF_UNICODETEXT},
};

pub(super) struct System;

impl System {
    pub fn supported(_: &Window) -> bool {
        true
    }

    pub fn new(_: &mut App) -> Option<Self> {
        Some(Self)
    }

    pub fn version(&self) -> Option<u64> {
        let value = unsafe { GetClipboardSequenceNumber() };
        (value != 0).then_some(u64::from(value))
    }

    pub fn read(
        &self,
        version: u64,
        _: Weak<()>,
        limit: usize,
        _: &mut App,
    ) -> Task<Option<String>> {
        Task::ready(self.plain(version, limit))
    }

    fn plain(&self, version: u64, limit: usize) -> Option<String> {
        if unsafe { OpenClipboard(std::ptr::null_mut()) } == 0 {
            return None;
        }
        let _close = Open;
        if self.version()? != version || !plain_formats() {
            return None;
        }
        let handle = unsafe { GetClipboardData(u32::from(CF_UNICODETEXT)) };
        if handle.is_null() || self.version()? != version {
            return None;
        }
        let size = unsafe { GlobalSize(handle) };
        if size < 2 || size > limit.checked_add(1)?.checked_mul(2)? || size > isize::MAX as usize {
            return None;
        }
        let bytes = unsafe { GlobalLock(handle) }.cast::<u16>();
        if bytes.is_null() {
            return None;
        }
        let units = unsafe { std::slice::from_raw_parts(bytes, size / 2) };
        let text = decode(units, limit);
        unsafe { GlobalUnlock(handle) };
        text
    }
}

struct Open;
impl Drop for Open {
    fn drop(&mut self) {
        unsafe { CloseClipboard() };
    }
}

fn decode(units: &[u16], limit: usize) -> Option<String> {
    let end = units.iter().position(|v| *v == 0)?;
    String::from_utf16(&units[..end])
        .ok()
        .filter(|text| text.len() <= limit)
}

fn plain_formats() -> bool {
    let count = unsafe { CountClipboardFormats() };
    if !(1..=64).contains(&count) {
        return false;
    }
    let mut format = 0;
    let mut unicode = false;
    for _ in 0..count {
        format = unsafe { EnumClipboardFormats(format) };
        match u16::try_from(format) {
            Ok(CF_UNICODETEXT) => unicode = true,
            Ok(CF_TEXT | CF_OEMTEXT | CF_LOCALE) => (),
            Ok(0xc000..=0xffff) => {
                let mut name = [0u16; 128];
                let n = unsafe {
                    GetClipboardFormatNameW(format, name.as_mut_ptr(), name.len() as i32)
                };
                if n <= 0 || !permitted(&String::from_utf16_lossy(&name[..n as usize])) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    unicode
}

fn permitted(name: &str) -> bool {
    matches!(
        name,
        "HTML Format" | "Rich Text Format" | "GPUI internal metadata" | "GPUI internal text hash"
    )
}

#[cfg(test)]
mod tests {
    use super::{decode, permitted};

    #[test]
    fn private_formats_and_unknown_formats_disallow_sharing() {
        for name in [
            "ExcludeClipboardContentFromMonitorProcessing",
            "CanIncludeInClipboardHistory",
            "CanUploadToCloudClipboard",
            "PNG",
            "FileNameW",
            "Private",
        ] {
            assert!(!permitted(name))
        }
    }

    #[test]
    fn unicode_needs_a_terminator_valid_pairs_and_room_for_utf8() {
        assert_eq!(decode(&[0x2713, 0], 3).as_deref(), Some("✓"));
        assert!(decode(&[0x2713, 0], 2).is_none());
        assert!(decode(&[0xD800, 0], 9).is_none());
        assert!(decode(&[32], 9).is_none());
    }
}
