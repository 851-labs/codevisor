use super::{Asset, Phase, Viewer, mesh::Mesh, raster::Camera};
use crate::widgets::button;
use anyhow::Result;
use desktop_ui::{column, muted, row, run};
use gpui::{prelude::*, *};
use std::sync::{Arc, LazyLock};
use tokio::sync::Semaphore;

const STILL: usize = 900;
const MOVING: usize = 360;
static WORKERS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(2)));

pub(in crate::preview) struct Software {
    mesh: Arc<Mesh>,
    pub image: Arc<RenderImage>,
    camera: Camera,
    visible: (Camera, usize),
    drawing: Option<Task<()>>,
    pointer: Option<Point<Pixels>>,
    limited: bool,
}

pub(super) async fn worker<T: Send + 'static>(
    body: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let permit = WORKERS.clone().acquire_owned().await?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        body()
    })
    .await?
}

impl Software {
    pub fn open(asset: Asset, cx: &mut Context<Viewer>) -> Phase {
        let work = worker(move || {
            let mesh = Arc::new(Mesh::parse(&asset.format, &asset.data)?);
            let image = mesh.draw(Camera::default(), STILL)?;
            Ok((mesh, image))
        });
        let task = run(cx, work, |viewer, result, _| {
            viewer.phase = match result {
                Err(error) => Phase::Failed(error.to_string()),
                Ok((mesh, image)) => Phase::Mesh(Self {
                    mesh,
                    image,
                    camera: Camera::default(),
                    visible: (Camera::default(), STILL),
                    pointer: None,
                    drawing: None,
                    limited: false,
                }),
            };
        });
        Phase::Loading { _task: task }
    }

    fn render_next(&mut self, cx: &mut Context<Viewer>) {
        let height = if self.pointer.is_some() {
            MOVING
        } else {
            STILL
        };
        let target = (self.camera, height);
        if self.drawing.is_some() || self.visible == target {
            return;
        }
        let mesh = self.mesh.clone();
        let work = worker(move || mesh.draw(target.0, height));
        self.drawing = Some(run(cx, work, move |viewer, result, cx| {
            let Phase::Mesh(scene) = &mut viewer.phase else {
                return;
            };
            scene.drawing = None;
            match result {
                Ok(image) => {
                    cx.drop_image(std::mem::replace(&mut scene.image, image), None);
                    scene.visible = target;
                    scene.limited = false;
                    scene.render_next(cx);
                }
                Err(_) => {
                    scene.camera = scene.visible.0;
                    scene.limited = true;
                }
            }
        }));
    }

    fn reset(&mut self, cx: &mut Context<Viewer>) {
        self.pointer = None;
        self.camera = Camera::default();
        self.limited = false;
        self.render_next(cx);
        cx.notify();
    }

    pub fn element(&self, cx: &Context<Viewer>) -> AnyElement {
        let message = if self.limited {
            "Cannot render that angle or zoom. Try another view."
        } else {
            "Basic 3D view · Drag to rotate, scroll to zoom"
        };
        column()
            .size_full()
            .min_h_0()
            .min_w_0()
            .child(self.viewport(cx))
            .child(
                row()
                    .w_full()
                    .p_2()
                    .gap_2()
                    .child(muted(message, cx).text_size(px(11.)).flex_1().min_w_0())
                    .child(
                        button("model-reset", "Reset View", true, cx).on_click(cx.listener(
                            |viewer, _, _, cx| {
                                if let Phase::Mesh(scene) = &mut viewer.phase {
                                    scene.reset(cx);
                                }
                            },
                        )),
                    ),
            )
            .into_any_element()
    }

    fn viewport(&self, cx: &Context<Viewer>) -> impl IntoElement + use<> {
        div()
            .id("model-viewport")
            .aria_label("3D model")
            .cursor(CursorStyle::OpenHand)
            .flex_1()
            .w_full()
            .min_h_0()
            .relative()
            .overflow_hidden()
            .child(
                img(self.image.clone())
                    .absolute()
                    .inset_0()
                    .size_full()
                    .object_fit(ObjectFit::Contain),
            )
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|viewer, event: &MouseDownEvent, window, cx| {
                    viewer.focus(window, cx);
                    if let Phase::Mesh(scene) = &mut viewer.phase {
                        if event.click_count == 2 {
                            scene.reset(cx);
                        } else {
                            scene.pointer = Some(event.position);
                        }
                    }
                }),
            )
            .on_mouse_move(cx.listener(|viewer, event: &MouseMoveEvent, _, cx| {
                if let Phase::Mesh(scene) = &mut viewer.phase
                    && let Some(start) = scene.pointer
                {
                    if event.dragging() {
                        let delta = event.position - start;
                        scene.camera.rotate(delta.x.as_f32(), delta.y.as_f32());
                        scene.pointer = Some(event.position);
                    } else {
                        scene.pointer = None;
                    }
                    scene.render_next(cx);
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(stop_dragging))
            .on_mouse_up_out(MouseButton::Left, cx.listener(stop_dragging))
            .on_pinch(cx.listener(|viewer, event: &PinchEvent, _, cx| {
                zoom(viewer, 1. + event.delta, cx);
            }))
            .on_scroll(cx.listener(|viewer, event: &ScrollEvent, _, cx| {
                let delta = event.delta.pixel_delta(px(24.));
                zoom(viewer, (delta.y.as_f32() / 240.).exp(), cx);
            }))
    }
}

fn stop_dragging(viewer: &mut Viewer, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Viewer>) {
    if let Phase::Mesh(scene) = &mut viewer.phase
        && scene.pointer.take().is_some()
    {
        scene.render_next(cx);
    }
}

fn zoom(viewer: &mut Viewer, factor: f32, cx: &mut Context<Viewer>) {
    if let Phase::Mesh(scene) = &mut viewer.phase {
        scene.camera.scale(factor);
        scene.render_next(cx);
        cx.stop_propagation();
    }
}
