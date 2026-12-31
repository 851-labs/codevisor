use std::slice;

pub unsafe fn given<'a>(start: *const u8, length: usize) -> &'a [u8] {
    if length == 0 || start.is_null() {
        return &[];
    }
    unsafe { slice::from_raw_parts(start, length) }
}

pub unsafe fn wanted<'a>(start: *mut u8, length: usize) -> &'a mut [u8] {
    if length == 0 || start.is_null() {
        return &mut [];
    }
    unsafe { slice::from_raw_parts_mut(start, length) }
}

pub fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

pub fn put(text: &str, out: &mut [u8]) -> usize {
    let taken = text.len().min(out.len());
    out[..taken].copy_from_slice(&text.as_bytes()[..taken]);
    text.len()
}
