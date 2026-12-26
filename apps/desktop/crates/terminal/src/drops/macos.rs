use super::{MAX_BYTES, Payload};
use crate::TerminalPane;
use async_channel::Sender;
use gpui::{
    AnyWindowHandle, Bounds, Context, Hitbox, HitboxBehavior, Pixels, Point, Task, Window, point,
    px,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{ffi::c_void, ptr::NonNull};

struct Drag {
    point: Point<Pixels>,
    payload: Payload,
}

pub(crate) struct Target {
    view: NonNull<c_void>,
    hitbox: Hitbox,
    sender: Box<Sender<Drag>>,
    window: AnyWindowHandle,
    _listen: Task<()>,
}

impl TerminalPane {
    pub(crate) fn layout_drop_target(
        &mut self,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let writable = self.can_drop(window);
        let Some(worker) = &mut self.worker else {
            return;
        };
        let visible = bounds.intersect(&window.content_mask().bounds);
        if !writable || visible.is_empty() {
            worker.drop_target = None;
            return;
        }
        let hitbox = window.insert_hitbox(visible, HitboxBehavior::Normal);
        if let Some(target) = &mut worker.drop_target
            && target.window == Window::window_handle(window)
        {
            target.place(visible);
            target.hitbox = hitbox;
        } else {
            worker.drop_target = Target::new(hitbox, window, cx);
        }
    }

    fn receive_drop(
        &mut self,
        drag: Drag,
        origin: &Sender<Drag>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(target) = self.worker.as_ref().and_then(|w| w.drop_target.as_ref()) else {
            return;
        };
        if target.window != Window::window_handle(window)
            || !accepts(
                origin,
                &target.sender,
                cx.has_active_drag(),
                target.hitbox.is_hovered_at(drag.point, window),
            )
        {
            return;
        }
        self.paste_drop(drag.payload, window, cx);
    }
}

fn accepts(
    origin: &Sender<Drag>,
    current: &Sender<Drag>,
    internal_drag: bool,
    hovered: bool,
) -> bool {
    origin.same_channel(current) && !internal_drag && hovered
}

impl Target {
    fn new(hitbox: Hitbox, window: &mut Window, cx: &mut Context<TerminalPane>) -> Option<Self> {
        let RawWindowHandle::AppKit(appkit) = HasWindowHandle::window_handle(window).ok()?.as_raw()
        else {
            return None;
        };
        let (sender, receiver) = async_channel::bounded(1);
        let sender = Box::new(sender);
        let view = NonNull::new(unsafe {
            cv_terminal_drop_create(
                appkit.ns_view.as_ptr(),
                std::ptr::from_ref(&*sender).cast(),
                receive,
            )
        })?;
        let origin = sender.downgrade();
        let listen = cx.spawn_in(window, async move |this, cx| {
            while let Ok(drag) = receiver.recv().await {
                let Some(origin) = origin.upgrade() else {
                    break;
                };
                if this
                    .update_in(cx, |pane, w, cx| pane.receive_drop(drag, &origin, w, cx))
                    .is_err()
                {
                    break;
                }
            }
        });
        let target = Self {
            view,
            hitbox,
            sender,
            window: Window::window_handle(window),
            _listen: listen,
        };
        target.place(target.hitbox.bounds);
        Some(target)
    }

    fn place(&self, bounds: Bounds<Pixels>) {
        unsafe {
            cv_terminal_drop_place(
                self.view.as_ptr(),
                bounds.origin.x.into(),
                bounds.origin.y.into(),
                bounds.size.width.into(),
                bounds.size.height.into(),
            );
        }
    }
}

impl Drop for Target {
    fn drop(&mut self) {
        unsafe {
            cv_terminal_drop_remove(self.view.as_ptr());
        }
    }
}

unsafe extern "C" fn receive(
    sender: *const c_void,
    x: f32,
    y: f32,
    data: *const u8,
    len: usize,
    kind: u8,
) -> bool {
    if sender.is_null()
        || data.is_null()
        || len == 0
        || len > MAX_BYTES
        || !x.is_finite()
        || !y.is_finite()
    {
        return false;
    }
    let Some(payload) = decode(unsafe { std::slice::from_raw_parts(data, len) }, kind) else {
        return false;
    };
    unsafe { &*sender.cast::<Sender<Drag>>() }
        .try_send(Drag {
            point: point(px(x), px(y)),
            payload,
        })
        .is_ok()
}

fn decode(data: &[u8], kind: u8) -> Option<Payload> {
    match kind {
        0 | 1 => Payload::decode(data, kind == 1),
        2 => {
            let paths: Vec<String> = serde_json::from_slice(data).ok()?;
            if paths.is_empty()
                || paths.len() > 4096
                || paths
                    .iter()
                    .any(|p| !p.starts_with('/') || p.contains(['\0', '\x1b', '\u{9b}']))
            {
                return None;
            }
            Some(Payload::Files(paths))
        }
        _ => None,
    }
}

unsafe extern "C" {
    fn cv_terminal_drop_create(
        view: *mut c_void,
        sender: *const c_void,
        receive: unsafe extern "C" fn(*const c_void, f32, f32, *const u8, usize, u8) -> bool,
    ) -> *mut c_void;
    fn cv_terminal_drop_place(view: *mut c_void, x: f32, y: f32, width: f32, height: f32);
    fn cv_terminal_drop_remove(view: *mut c_void);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_url_only_offers_use_individual_shell_escaping_without_text_fallback() {
        let payload = decode(br#"["/tmp/first file","/tmp/second$"]"#, 2).unwrap();
        assert_eq!(
            payload.into_paste(crate::clipboard::Shell::Unix),
            r"/tmp/first\ file /tmp/second\$"
        );
        for invalid in [
            r#"[]"#,
            r#"["relative"]"#,
            r#"["/tmp/first",""]"#,
            r#"["/tmp/\u001b"]"#,
        ] {
            assert!(decode(invalid.as_bytes(), 2).is_none());
        }
        assert!(decode(b"text", 99).is_none());
    }

    #[test]
    fn only_the_original_uncovered_target_can_consume_a_native_drop() {
        let (source, _reader) = async_channel::bounded(1);
        let (other, _other_reader) = async_channel::bounded(1);
        assert!(accepts(&source, &source.clone(), false, true));
        assert!(!accepts(&source, &other, false, true));
        assert!(!accepts(&source, &source, true, true));
        assert!(!accepts(&source, &source, false, false));
    }

    #[test]
    fn native_callback_copies_bounded_valid_drags_only_once() {
        let (sender, reader) = async_channel::bounded::<Drag>(1);
        let submit = |x: f32, bytes: &[u8], link: bool| unsafe {
            receive(
                std::ptr::from_ref(&sender).cast(),
                x,
                73.,
                bytes.as_ptr(),
                bytes.len(),
                u8::from(link),
            )
        };
        assert!(!submit(f32::NAN, b"text", false));
        assert!(!submit(24., b"", false));
        assert!(!submit(24., &[0xFF], false));
        assert!(!submit(24., &vec![b'x'; MAX_BYTES + 1], false));
        assert!(!submit(24., b"not a link", true));
        let mut data = b"plain".to_vec();
        assert!(submit(24., &data, false));
        data.fill(b'*');
        assert!(!submit(24., b"another", false));
        let drag = reader.try_recv().unwrap();
        assert_eq!(drag.point, point(px(24.), px(73.)));
        assert!(matches!(drag.payload, Payload::Text(text) if text=="plain"));
        assert!(reader.is_empty());
        drop(reader);
        assert!(!submit(24., b"text", false));
    }
}
