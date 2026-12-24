use super::{Pressure, Sender};
use gpui::App;

pub(super) use platform::Monitor;

#[cfg(target_os = "macos")]
mod platform {
    use super::{App, Pressure, Sender};
    use std::ffi::c_void;

    unsafe extern "C" {
        fn cvb_memory_start(
            context: *mut c_void,
            notify: unsafe extern "C" fn(*mut c_void, bool),
            destroy: unsafe extern "C" fn(*mut c_void),
        ) -> *mut c_void;
        fn cvb_memory_stop(handle: *mut c_void);
    }

    pub(crate) struct Monitor(*mut c_void);

    impl Monitor {
        pub(crate) fn new(requests: Sender<Pressure>, _: &mut App) -> Self {
            let context = Box::into_raw(Box::new(requests));
            Self(unsafe { cvb_memory_start(context.cast(), signal, release) })
        }
    }

    unsafe extern "C" fn signal(context: *mut c_void, critical: bool) {
        let tx = unsafe { &*context.cast::<Sender<Pressure>>() };
        let _ = tx.try_send(Pressure::Automatic { critical });
    }

    unsafe extern "C" fn release(context: *mut c_void) {
        drop(unsafe { Box::from_raw(context.cast::<Sender<Pressure>>()) });
    }

    impl Drop for Monitor {
        fn drop(&mut self) {
            unsafe { cvb_memory_stop(self.0) }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::{App, Pressure, Sender};
    use gtk::{
        gio::{MemoryMonitor, MemoryMonitorWarningLevel, prelude::MemoryMonitorExt},
        glib::{SignalHandlerId, prelude::ObjectExt},
    };

    pub(crate) struct Monitor {
        monitor: MemoryMonitor,
        signal: Option<SignalHandlerId>,
    }

    impl Monitor {
        pub(crate) fn new(requests: Sender<Pressure>, _: &mut App) -> Self {
            let monitor = MemoryMonitor::dup_default();
            let signal = monitor.connect_low_memory_warning(move |_, level| {
                let critical = level == MemoryMonitorWarningLevel::Critical;
                let _ = requests.try_send(Pressure::Automatic { critical });
            });
            Self {
                monitor,
                signal: Some(signal),
            }
        }
    }

    impl Drop for Monitor {
        fn drop(&mut self) {
            if let Some(signal) = self.signal.take() {
                self.monitor.disconnect(signal);
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{App, Pressure, Sender};
    use gpui::Task;
    use std::time::Duration;
    use windows::Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::Memory::{
            CreateMemoryResourceNotification, LowMemoryResourceNotification,
            QueryMemoryResourceNotification,
        },
    };

    struct Notification(HANDLE);

    impl Notification {
        fn low(&self) -> Option<bool> {
            let mut state = Default::default();
            unsafe { QueryMemoryResourceNotification(self.0, &mut state) }.ok()?;
            Some(state.as_bool())
        }
    }

    impl Drop for Notification {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    pub(crate) struct Monitor {
        _task: Option<Task<()>>,
    }

    impl Monitor {
        pub(crate) fn new(requests: Sender<Pressure>, cx: &mut App) -> Self {
            let notification =
                unsafe { CreateMemoryResourceNotification(LowMemoryResourceNotification) };
            let task = notification.ok().map(|handle| {
                let notification = Notification(handle);
                cx.spawn(async move |cx| {
                    let mut warned = false;
                    loop {
                        cx.background_executor().timer(Duration::from_secs(5)).await;
                        let Some(low) = notification.low() else {
                            break;
                        };
                        if low && !warned {
                            let _ = requests.try_send(Pressure::Automatic { critical: false });
                        }
                        warned = low;
                    }
                })
            });
            Self { _task: task }
        }
    }
}
