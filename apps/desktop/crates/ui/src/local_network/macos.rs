use super::permission::{Decision, Reading};
use async_channel::Sender;
use gpui::{App, Context, Task, Window};
use std::{
    ffi::{CStr, c_char, c_void},
    ptr::NonNull,
    time::Instant,
};

type Sink = Sender<(Reading, String)>;

unsafe extern "C" {
    fn CVLANStart(
        context: *mut c_void,
        report: extern "C" fn(*mut c_void, u8, *const c_char),
        release: extern "C" fn(*mut c_void),
    ) -> *mut c_void;
    fn CVLANStop(handle: *mut c_void);
}

struct Connection(NonNull<c_void>);

impl Drop for Connection {
    fn drop(&mut self) {
        unsafe { CVLANStop(self.0.as_ptr()) }
    }
}

extern "C" fn report(context: *mut c_void, state: u8, name: *const c_char) {
    let sender = unsafe { &*context.cast::<Sink>() };
    let reading = match state {
        1 => Reading::Allowed,
        2 => Reading::Denied,
        _ => Reading::Unavailable,
    };
    let name = if name.is_null() {
        "Codevisor"
    } else {
        unsafe { CStr::from_ptr(name) }
            .to_str()
            .ok()
            .map(str::trim)
            .filter(|name| !name.is_empty() && !name.contains(char::is_control))
            .unwrap_or("Codevisor")
    };
    let _ = sender.force_send((reading, name.to_owned()));
}

extern "C" fn release(context: *mut c_void) {
    drop(unsafe { Box::from_raw(context.cast::<Sink>()) });
}

#[derive(Default)]
struct Monitor {
    connection: Option<Connection>,
    events: Option<Task<()>>,
    delay: Option<Task<()>>,
    state: Decision,
    name: String,
}

impl Monitor {
    fn start(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut monitor = Self::default();
        monitor.watch(cx);
        cx.observe_window_activation(window, |monitor, window, cx| {
            if monitor.connection.is_none() && window.is_window_active() {
                monitor.watch(cx);
            }
        })
        .detach();
        monitor
    }

    fn watch(&mut self, cx: &mut Context<Self>) {
        let (send, receive) = async_channel::bounded::<(Reading, String)>(1);
        let context = Box::into_raw(Box::new(send)).cast();
        let handle = unsafe { CVLANStart(context, report, release) };
        let Some(connection) = NonNull::new(handle) else {
            return;
        };
        self.connection = Some(Connection(connection));
        self.events = Some(cx.spawn(async move |weak, cx| {
            while let Ok((reading, name)) = receive.recv().await {
                if weak
                    .update(cx, |monitor, cx| monitor.observe(reading, name, cx))
                    .is_err()
                {
                    break;
                }
            }
        }));
    }

    fn observe(&mut self, reading: Reading, name: String, cx: &mut Context<Self>) {
        self.name = name;
        self.delay = None;
        let now = Instant::now();
        if let Some(deadline) = self.state.observe(reading, now).filter(|d| *d > now) {
            self.delay = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(deadline.saturating_duration_since(Instant::now()))
                    .await;
                let _ = weak.update(cx, |_, cx| cx.notify());
            }));
        }
        cx.notify();
    }
}

pub(super) fn blocked_app(window: &mut Window, cx: &mut App) -> Option<String> {
    let state = window.use_state(cx, Monitor::start);
    let monitor = state.read(cx);
    monitor
        .state
        .blocked(Instant::now())
        .then(|| monitor.name.clone())
}

#[cfg(test)]
mod tests {
    use super::{Reading, Sink, release, report};
    use std::net::Ipv4Addr;
    unsafe extern "C" {
        fn CVLANNeighbor(address: u32, mask: u32) -> u32;
    }

    #[test]
    fn the_native_listener_owns_its_sender_and_keeps_only_the_latest_path() {
        let (sender, receiver) = async_channel::bounded(1);
        let context = Box::into_raw(Box::<Sink>::new(sender)).cast();
        report(context, 2, c"Development App".as_ptr());
        report(context, 1, c"Development App".as_ptr());
        assert!(
            matches!(receiver.try_recv(),Ok((Reading::Allowed, name)) if name=="Development App")
        );
        assert!(receiver.is_empty());
        report(context, 255, std::ptr::null());
        assert!(
            matches!(receiver.try_recv(), Ok((Reading::Unavailable,name)) if name=="Codevisor")
        );
        report(context, 2, c"Development App".as_ptr());
        assert!(
            matches!(receiver.try_recv(),Ok((Reading::Denied,name)) if name=="Development App")
        );
        drop(receiver);
        report(context, 1, std::ptr::null());
        release(context);
    }

    #[test]
    fn choose_a_lan_neighbor_except_reserved_hosts_and_link_local_or_tiny_subnets() {
        for (address, prefix, expected) in [
            ("192.168.10.200", 24, "192.168.10.201"),
            ("192.168.10.253", 24, "192.168.10.252"),
            ("10.0.0.2", 8, "10.0.0.3"),
            ("192.168.1.6", 29, "192.168.1.5"),
            ("169.254.3.4", 16, "0.0.0.0"),
            ("192.168.10.1", 30, "0.0.0.0"),
            ("10.0.0.2", 7, "0.0.0.0"),
        ] {
            let host = u32::from(address.parse::<Ipv4Addr>().unwrap());
            let value = unsafe { CVLANNeighbor(host, u32::MAX << (32 - prefix)) };
            assert_eq!(Ipv4Addr::from(value).to_string(), expected);
        }
        assert_eq!(unsafe { CVLANNeighbor(0xc0a80013, 0xff00ff00) }, 0);
    }
}
