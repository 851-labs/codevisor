use super::{Guid, Interface, Status, guid};
use std::{
    mem::ManuallyDrop,
    ptr::null_mut,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

const IID_UNKNOWN: Guid = guid(0x00000000_0000_0000_c000_000000000046);
const IID_PROGRESS_SINK: Guid = guid(0x04b0f1a7_9490_44bc_96e1_4296a31252e2);
const TSF_DELETE_RECYCLE_IF_POSSIBLE: u32 = 0x80;
const S_OK: Status = 0;
const E_NOINTERFACE: Status = 0x80004002_u32 as Status;
const E_POINTER: Status = 0x80004003_u32 as Status;
const E_ABORT: Status = 0x80004004_u32 as Status;

pub(super) struct RecycleOnly(*const Sink);

impl RecycleOnly {
    pub fn new() -> Self {
        Self(Arc::into_raw(Arc::new(Sink {
            methods: &METHODS,
            recycled: AtomicBool::new(false),
        })))
    }

    pub fn as_raw(&self) -> Interface {
        self.0.cast_mut().cast()
    }

    pub fn recycled(&self) -> bool {
        unsafe { (*self.0).recycled.load(Ordering::Acquire) }
    }
}

impl Drop for RecycleOnly {
    fn drop(&mut self) {
        unsafe { Arc::decrement_strong_count(self.0) };
    }
}

#[repr(C)]
struct Sink {
    methods: &'static Methods,
    recycled: AtomicBool,
}

unsafe extern "system" fn query(
    this: *const Sink,
    iid: *const Guid,
    out: *mut Interface,
) -> Status {
    if out.is_null() || iid.is_null() {
        return E_POINTER;
    }
    unsafe { *out = null_mut() };
    let iid = unsafe { &*iid };
    if iid != &IID_UNKNOWN && iid != &IID_PROGRESS_SINK {
        return E_NOINTERFACE;
    }
    unsafe {
        add_ref(this);
        *out = this.cast_mut().cast();
    }
    S_OK
}

unsafe extern "system" fn add_ref(this: *const Sink) -> u32 {
    unsafe { Arc::increment_strong_count(this) };
    let owner = ManuallyDrop::new(unsafe { Arc::from_raw(this) });
    Arc::strong_count(&owner) as u32
}

unsafe extern "system" fn release(this: *const Sink) -> u32 {
    let owner = unsafe { Arc::from_raw(this) };
    (Arc::strong_count(&owner) - 1) as u32
}

extern "system" fn pre_delete(_: *const Sink, flags: u32, _: Interface) -> Status {
    if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE == 0 {
        return E_ABORT;
    }
    S_OK
}

unsafe extern "system" fn post_delete(
    this: *const Sink,
    _: u32,
    _: Interface,
    status: Status,
    recycled: Interface,
) -> Status {
    if status != S_OK || recycled.is_null() {
        return E_ABORT;
    }
    unsafe { (*this).recycled.store(true, Ordering::Release) };
    S_OK
}

type Event = extern "system" fn(*const Sink) -> Status;
type PreName = extern "system" fn(*const Sink, u32, Interface, *const u16) -> Status;
type PreTransfer = extern "system" fn(*const Sink, u32, Interface, Interface, *const u16) -> Status;
type PostTransfer = extern "system" fn(
    *const Sink,
    u32,
    Interface,
    Interface,
    *const u16,
    Status,
    Interface,
) -> Status;

#[repr(C)]
struct Methods {
    query: unsafe extern "system" fn(*const Sink, *const Guid, *mut Interface) -> Status,
    add_ref: unsafe extern "system" fn(*const Sink) -> u32,
    release: unsafe extern "system" fn(*const Sink) -> u32,
    start: Event,
    finish: extern "system" fn(*const Sink, Status) -> Status,
    pre_rename: PreName,
    post_rename:
        extern "system" fn(*const Sink, u32, Interface, *const u16, Status, Interface) -> Status,
    pre_move: PreTransfer,
    post_move: PostTransfer,
    pre_copy: PreTransfer,
    post_copy: PostTransfer,
    pre_delete: extern "system" fn(*const Sink, u32, Interface) -> Status,
    post_delete:
        unsafe extern "system" fn(*const Sink, u32, Interface, Status, Interface) -> Status,
    pre_new: PreName,
    post_new: extern "system" fn(
        *const Sink,
        u32,
        Interface,
        *const u16,
        *const u16,
        u32,
        Status,
        Interface,
    ) -> Status,
    update: extern "system" fn(*const Sink, u32, u32) -> Status,
    reset: Event,
    pause: Event,
    resume: Event,
}

static METHODS: Methods = Methods {
    query,
    add_ref,
    release,
    start: event,
    finish,
    pre_rename: refuse_name,
    post_rename,
    pre_move: refuse_transfer,
    post_move: post_transfer,
    pre_copy: refuse_transfer,
    post_copy: post_transfer,
    pre_delete,
    post_delete,
    pre_new: refuse_name,
    post_new,
    update,
    reset: event,
    pause: event,
    resume: event,
};

extern "system" fn event(_: *const Sink) -> Status {
    S_OK
}
extern "system" fn finish(_: *const Sink, _: Status) -> Status {
    S_OK
}
extern "system" fn update(_: *const Sink, _: u32, _: u32) -> Status {
    S_OK
}
extern "system" fn refuse_name(_: *const Sink, _: u32, _: Interface, _: *const u16) -> Status {
    E_ABORT
}
extern "system" fn refuse_transfer(
    _: *const Sink,
    _: u32,
    _: Interface,
    _: Interface,
    _: *const u16,
) -> Status {
    E_ABORT
}
extern "system" fn post_rename(
    _: *const Sink,
    _: u32,
    _: Interface,
    _: *const u16,
    _: Status,
    _: Interface,
) -> Status {
    S_OK
}
extern "system" fn post_transfer(
    _: *const Sink,
    _: u32,
    _: Interface,
    _: Interface,
    _: *const u16,
    _: Status,
    _: Interface,
) -> Status {
    S_OK
}
extern "system" fn post_new(
    _: *const Sink,
    _: u32,
    _: Interface,
    _: *const u16,
    _: *const u16,
    _: u32,
    _: Status,
    _: Interface,
) -> Status {
    S_OK
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr::null;

    #[test]
    fn the_shell_must_request_recycling_before_it_can_touch_an_item() {
        assert_eq!(pre_delete(null(), 0, null_mut()), E_ABORT);
        assert_eq!(pre_delete(null(), 0x40, null_mut()), E_ABORT);
        assert_eq!(pre_delete(null(), 0x80, null_mut()), S_OK);
    }
}
