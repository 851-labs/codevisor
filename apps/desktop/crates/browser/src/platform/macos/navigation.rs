use super::{Events, Owner, Reply, WebView, string};
use crate::platform::{self, Frame};
use std::ffi::{CString, c_char, c_void};
use url::Url;

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_preview_link(events: &Events, url: *const c_char) {
    events.preview_link(&unsafe { string(url) });
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_allow(
    events: &Events,
    url: *const c_char,
    frame: u32,
    tab: bool,
    shift: bool,
    alt: bool,
) -> bool {
    let frame = match frame {
        0 => Frame::Main,
        1 => Frame::Child,
        2 => Frame::popup(tab, shift, alt),
        3 => Frame::Response,
        _ => return false,
    };
    events.allow(&unsafe { string(url) }, frame)
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_redirect_form(
    events: &Events,
    url: *const c_char,
    request: *mut c_void,
    redirect: Reply,
) -> bool {
    let address = unsafe { string(url) };
    if events.plugin.is_some() || !events.allow(&address, Frame::Response) {
        return false;
    }
    let Ok(url) = Url::parse(&address) else {
        return false;
    };
    let target = platform::target(&url);
    if target == url {
        return false;
    }
    let Ok(target) = CString::new(target.as_str()) else {
        return false;
    };
    unsafe { redirect(request, target.as_ptr()) };
    true
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_allow_popup(
    events: &Events,
    url: *const c_char,
    mounted: bool,
    tab: bool,
    shift: bool,
    alt: bool,
) -> bool {
    let url = unsafe { string(url) };
    if !events.allow_popup(&url) {
        return false;
    }
    if !mounted || events.popup.is_none() {
        events.allow(&url, Frame::popup(tab, shift, alt));
        return false;
    }
    true
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_adopt_popup(
    events: &Events,
    url: *const c_char,
    child: *mut c_void,
    tab: bool,
    shift: bool,
    alt: bool,
) -> bool {
    let frame = Frame::popup(tab, shift, alt);
    let Some(request) = events.begin_popup(&unsafe { string(url) }, frame) else {
        return false;
    };
    let Ok(profile) = CString::new(request.proxy().profile.as_str()) else {
        return false;
    };
    let Some(owner) = Owner::new(request.events(), |context| unsafe {
        cvb_retain_popup(child, context, profile.as_ptr())
    }) else {
        return false;
    };
    request.submit(move |window, cx| WebView::mount(owner, window, cx))
}

unsafe extern "C" {
    fn cvb_retain_popup(
        handle: *mut c_void,
        context: *const c_void,
        profile: *const c_char,
    ) -> *mut c_void;
}

#[cfg(test)]
mod tests;
