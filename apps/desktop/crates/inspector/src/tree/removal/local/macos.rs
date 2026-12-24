use super::Entry;
use anyhow::{Result, ensure};
use std::{
    ffi::{CStr, c_char, c_void},
    mem::transmute,
    ptr::{null, null_mut},
};

type Object = *mut c_void;
type Selector = *const c_void;
type Property = unsafe extern "C" fn(Object, Selector) -> Object;
#[cfg(target_arch = "aarch64")]
type ObjcBool = bool;
#[cfg(not(target_arch = "aarch64"))]
type ObjcBool = i8;
type TrashItem =
    unsafe extern "C" fn(Object, Selector, Object, *mut Object, *mut Object) -> ObjcBool;

pub(super) fn recycle_item(entry: &Entry) -> Result<()> {
    let directory = entry.is_directory && !entry.is_symbolic_link;
    let url = unsafe {
        CFURLCreateFromFileSystemRepresentation(
            null(),
            entry.path.as_ptr(),
            entry.path.len() as isize,
            directory.into(),
        )
    };
    ensure!(!url.is_null(), "Couldn’t create a file URL.");
    let pool = unsafe { objc_autoreleasePoolPush() };
    let result = unsafe { trash(url) };
    unsafe {
        CFRelease(url);
        objc_autoreleasePoolPop(pool);
    }
    result
}

unsafe fn trash(url: Object) -> Result<()> {
    let property: Property = unsafe { transmute(objc_msgSend as *const ()) };
    let trash_item: TrashItem = unsafe { transmute(objc_msgSend as *const ()) };
    let manager = unsafe {
        property(
            objc_getClass(c"NSFileManager".as_ptr()),
            sel_registerName(c"defaultManager".as_ptr()),
        )
    };
    ensure!(!manager.is_null(), "File Manager is unavailable.");
    let selector = unsafe { sel_registerName(c"trashItemAtURL:resultingItemURL:error:".as_ptr()) };
    let mut error = null_mut();
    if unsafe { trash_item(manager, selector, url, null_mut(), &mut error) } as i8 != 0 {
        return Ok(());
    }
    let message = unsafe {
        let description = property(error, sel_registerName(c"localizedDescription".as_ptr()));
        property(description, sel_registerName(c"UTF8String".as_ptr()))
    };
    ensure!(!message.is_null(), "Couldn’t move the item to Trash.");
    let message = unsafe { CStr::from_ptr(message.cast()) }.to_string_lossy();
    anyhow::bail!("{message}");
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFURLCreateFromFileSystemRepresentation(
        allocator: *const c_void,
        bytes: *const u8,
        length: isize,
        directory: u8,
    ) -> Object;
    fn CFRelease(object: Object);
}

#[link(name = "Foundation", kind = "framework")]
#[link(name = "objc")]
unsafe extern "C" {
    fn objc_getClass(name: *const c_char) -> Object;
    fn sel_registerName(name: *const c_char) -> Selector;
    fn objc_msgSend();
    fn objc_autoreleasePoolPush() -> Object;
    fn objc_autoreleasePoolPop(pool: Object);
}
