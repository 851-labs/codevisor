use super::{
    Face,
    chrome::HardwareButton,
    fold::{Fold, Slice},
    hardware::Buttons,
    motion::Pose,
};
use crate::{
    ScreenPane,
    display::{Rect, fit},
    session::Picture,
};
use gpui::{Bounds, BoxShadow, Pixels, Point, Size, Window, fill, point, px, rgb, rgba, size};
use std::{sync::Arc, time::Instant};

pub(crate) struct DeviceCanvas {
    face: Arc<Face>,
    envelope: Size<f32>,
    turns: u8,
    pose: Pose,
    preview: Option<super::rotation::Preview>,
    buttons: Buttons,
}

impl ScreenPane {
    pub(crate) fn device_canvas(&self) -> Option<DeviceCanvas> {
        if !self.simulator {
            return None;
        }
        let state = &self.view.device;
        let held = self.sim.rotation.held.as_ref();
        let face = held
            .map(|still| still.face.clone())
            .or_else(|| self.sim.face.clone())
            .unwrap_or_else(|| {
                let dimensions = if let Some(picture) = &self.view.picture {
                    let display = picture.presented();
                    display.map(|n| n * 874. / display.width.max(display.height))
                } else if self
                    .device()
                    .is_some_and(|d| d.device_type.product_family == "Apple TV")
                {
                    size(960., 540.)
                } else {
                    size(402., 874.)
                };
                Arc::new(Face::bare(dimensions, 0.))
            });
        let envelope = self.sim.profile.as_ref().and_then(|p| p.fold_size(state));
        let pose = if let Some(still) = held {
            Pose {
                standby: Some(still.picture.clone()),
                ..Default::default()
            }
        } else if envelope.is_some() {
            self.sim.motion.pose(state)
        } else {
            Pose::default()
        };
        Some(DeviceCanvas {
            envelope: envelope.unwrap_or(face.canvas),
            face,
            turns: state.turns(),
            pose,
            preview: self.sim.rotation.preview.clone(),
            buttons: self.sim.hardware.paint(Instant::now()),
        })
    }
}

pub(crate) struct Scene {
    device: DeviceCanvas,
    area: Rect,
    origin: Point<Pixels>,
    scale: f32,
    fold: Option<Fold>,
    other: Option<(Box<Scene>, Arc<Picture>)>,
}

impl DeviceCanvas {
    pub fn place(self, area: Rect) -> Scene {
        let top = area.top().max(px(52.)) + px(16.);
        let available = Rect::new(
            point(area.left() + px(16.), top),
            size(
                (area.size.width - px(32.)).max(px(1.)),
                (area.bottom() - top - px(4.)).max(px(1.)),
            ),
        );
        let (_, scale) = fit(available, self.envelope, 1.5);
        let mut scene = Scene::new(self, available, scale);
        if let Some(hinge) = scene.device.pose.hinge {
            let held = scene.device.pose.held;
            if let Some(still) = scene.device.pose.other.take() {
                let device = DeviceCanvas {
                    envelope: scene.device.envelope,
                    face: still.face,
                    turns: still.picture.turns,
                    buttons: Buttons::default(),
                    pose: Pose::default(),
                    preview: None,
                };
                let mut other = Scene::new(device, available, scale);
                let (inner, outer) = if scene.cover() {
                    (&mut other, &mut scene)
                } else {
                    (&mut scene, &mut other)
                };
                let (fold, cover) = Fold::pair(
                    inner.canvas(),
                    inner.bezel(),
                    Some(outer.bezel()),
                    held,
                    hinge,
                );
                inner.fold = Some(fold);
                outer.fold = cover;
                scene.other = Some((Box::new(other), still.picture));
            } else if !scene.cover() && hinge < 180. && hinge > 0. {
                scene.fold = Some(Fold::pair(scene.canvas(), scene.bezel(), None, held, hinge).0);
            }
        }
        scene
    }
}

impl Face {
    pub(super) fn matches_raw(&self, picture: &Picture) -> bool {
        let ratio = picture.width as f32
            / picture.height as f32
            / (self.screen.size.width / self.screen.size.height);
        (ratio - 1.).abs() < 0.01
    }

    pub(super) fn matches(&self, picture: &Picture, turns: u8) -> bool {
        let screen = self.screen.size;
        let frame = picture.presented();
        let ratio = (frame.width / frame.height) / (screen.width / screen.height);
        picture.turns == turns && (ratio - 1.).abs() < 0.01
    }
}

impl Scene {
    fn new(device: DeviceCanvas, area: Rect, scale: f32) -> Self {
        let center = area.center();
        let canvas = Rect::centered_at(center, device.face.canvas.map(|n| px(n * scale)));
        Self {
            device,
            origin: canvas.origin,
            area,
            scale,
            fold: None,
            other: None,
        }
    }

    fn cover(&self) -> bool {
        self.device.face.name == "primary"
    }

    fn canvas(&self) -> Rect {
        Rect::new(
            self.origin,
            self.device.face.canvas.map(|n| px(n * self.scale)),
        )
    }

    fn bezel(&self) -> Rect {
        self.place(self.device.face.bezel)
    }

    fn place(&self, rect: Bounds<f32>) -> Rect {
        rect.map(|v| px(v * self.scale)) + self.origin
    }

    pub fn screen(&self) -> Rect {
        self.place(self.device.face.screen)
    }

    pub fn flatten(&self, position: Point<Pixels>) -> Point<Pixels> {
        self.fold.map_or(position, |fold| fold.flatten(position))
    }

    fn interactive(&self) -> bool {
        self.other.is_none() && self.device.preview.is_none() && self.device.pose.standby.is_none()
    }

    pub fn live_screen(&self, picture: Option<&Picture>) -> Option<Rect> {
        (self.interactive() && picture.is_some_and(|p| self.matches(p))).then(|| self.screen())
    }

    pub fn button(&self, position: Point<Pixels>) -> Option<&str> {
        if !self.interactive() || self.screen().contains(&position) {
            return None;
        }
        self.device
            .face
            .buttons
            .iter()
            .rev()
            .find(|b| self.place(b.normal.union(&b.rollover)).contains(&position))
            .map(|b| b.name.as_str())
    }

    pub(super) fn hardware_frames(&self) -> impl Iterator<Item = (&HardwareButton, Rect)> {
        self.device.face.buttons.iter().filter_map(|button| {
            if !self.interactive() {
                return None;
            }
            let frame = self.place(self.device.buttons.frame(button));
            let bounds = match self.fold {
                Some(fold) => fold.outline(frame)?,
                None => frame,
            };
            Some((button, bounds))
        })
    }

    fn matches(&self, picture: &Picture) -> bool {
        self.device.face.matches(picture, self.device.turns)
    }

    pub fn paint(&self, picture: Option<&Picture>, window: &mut Window) {
        if let Some(preview) = &self.device.preview {
            return preview.paint(self.area, self.scale, window);
        }
        if self.device.pose.animating || self.device.buttons.animating() {
            window.request_animation_frame();
        }
        let picture = self
            .device
            .pose
            .standby
            .as_deref()
            .or_else(|| picture.filter(|p| self.matches(p)));
        if let Some((scene, old)) = &self.other
            && self.cover()
        {
            scene.paint_face(Some(old), window);
        }
        self.paint_face(picture, window);
        if let Some((scene, old)) = &self.other
            && !self.cover()
        {
            scene.paint_face(Some(old), window);
        }
    }

    fn paint_face(&self, picture: Option<&Picture>, window: &mut Window) {
        let face = &self.device.face;
        let shadow = BoxShadow::new(px(0.), px(10. * self.scale), rgba(0x00000059).into())
            .blur_radius(px(24. * self.scale));
        let outline = self.place(face.outline);
        if let Some(shadow_frame) = self
            .fold
            .map_or_else(|| Some(outline), |fold| fold.outline(outline))
        {
            window.paint_drop_shadows(
                shadow_frame,
                px(face.outer_radius * self.scale).into(),
                &[shadow],
            );
        }
        if let Some(fold) = self.fold {
            fold.paint(window, |slice, w| self.paint_slice(slice, picture, w));
        } else {
            self.paint_slice(Slice::flat(), picture, window);
        }
    }

    fn paint_slice(&self, slice: Slice, picture: Option<&Picture>, window: &mut Window) {
        let face = &self.device.face;
        let bezel = slice.apply(self.place(face.bezel));
        let screen = slice.apply(self.screen());
        let radius = px(face.radius * self.scale);
        self.buttons(slice, false, window);
        if let Some(frame) = &face.frame {
            let _ = window.paint_image(bezel, bezel, Default::default(), frame.clone(), 0, false);
        } else {
            window.paint_quad(
                fill(bezel, rgb(0x141414))
                    .corner_radii(px(face.outer_radius * self.scale))
                    .border_widths(px(1.))
                    .border_color(rgba(0xffffff1f)),
            );
        }
        self.buttons(slice, true, window);
        window.paint_quad(fill(screen, rgb(0)).corner_radii(radius));
        if let Some(picture) = picture {
            picture.paint(screen, radius, window);
        }
        if let Some(mask) = &face.cutout {
            let _ = window.paint_image(screen, screen, radius.into(), mask.clone(), 0, false);
        }
        if slice.shade != 0 {
            window.paint_quad(
                fill(
                    slice.apply(self.place(face.outline)),
                    rgba(slice.shade.into()),
                )
                .corner_radii(px(face.outer_radius * self.scale)),
            );
        }
    }

    fn buttons(&self, slice: Slice, on_top: bool, window: &mut Window) {
        let device = &self.device;
        for button in device.face.buttons.iter().filter(|b| b.on_top == on_top) {
            let image = if device.buttons.pressed(&button.name) {
                button.pressed.as_ref().unwrap_or(&button.image)
            } else {
                &button.image
            };
            let rect = device.buttons.frame(button);
            let area = slice.apply(self.place(rect));
            let _ = window.paint_image(area, area, Default::default(), image.clone(), 0, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::display::Viewport;
    use crate::session::render_image;
    use crate::simulator::touch::Touch;

    #[test]
    fn an_off_center_fold_projects_each_pinching_finger_independently() {
        let mut face = Face::bare(size(200., 300.), 0.);
        face.screen.origin.x += 5.;
        let device = DeviceCanvas {
            envelope: face.canvas,
            face: Arc::new(face),
            turns: 0,
            pose: Pose {
                hinge: Some(130.),
                ..Default::default()
            },
            preview: None,
            buttons: Buttons::default(),
        };
        let picture = Picture::single(image::RgbaImage::new(20, 30));
        let view = Viewport::new(
            Rect::new(point(px(0.), px(0.)), size(px(500.), px(800.))),
            Some(device),
            Some(&picture),
        );
        let hinge = view.screen.center() - point(px(7.5), px(0.));
        let mut touch = Touch::default();
        let begin = touch.begin(&view, hinge, true).unwrap();
        let fingers = &begin["touch"]["touches"];
        let first = fingers[0]["x"].as_f64().unwrap();
        let second = fingers[1]["x"].as_f64().unwrap();
        assert!((first - 0.475).abs() < 0.0001);
        assert!((0.527..0.528).contains(&second));
        let edge = point(view.screen.right(), view.screen.top() + px(80.));
        let outside = edge + point(px(200.), px(0.));
        let at_edge = touch.move_to(&view, edge).unwrap();
        let past_edge = touch.move_to(&view, outside).unwrap();
        assert_eq!(at_edge, past_edge);
    }

    #[test]
    fn artwork_and_touch_share_the_fitted_geometry_and_ignore_old_video() {
        let mut face = Face::bare(size(100., 200.), 10.);
        face.buttons.push(HardwareButton {
            name: "lock".into(),
            label: "Lock".into(),
            on_top: false,
            normal: Bounds::new(point(0., 20.), size(4., 24.)),
            rollover: Bounds::new(point(-2., 20.), size(4., 24.)),
            image: render_image(image::RgbaImage::new(4, 24)),
            pressed: None,
        });
        let mut scene = DeviceCanvas {
            envelope: face.canvas,
            face: Arc::new(face),
            turns: 1,
            pose: Pose::default(),
            preview: None,
            buttons: Buttons::default(),
        }
        .place(Rect::new(point(px(10.), px(10.)), size(px(500.), px(800.))));
        assert_eq!(scene.screen().size, size(px(150.), px(300.)));
        assert_eq!(scene.screen().center(), point(px(260.), px(437.)));
        assert_eq!(scene.button(scene.screen().center()), None);
        let (button, frame) = scene.hardware_frames().next().unwrap();
        assert_eq!(button.label, "Lock");
        assert_eq!(scene.button(frame.center()), Some("lock"));
        assert_eq!(
            scene.button(scene.origin + point(px(2.), px(45.))),
            Some("lock")
        );
        scene.device.pose.standby = Some(Arc::new(Picture::single(image::RgbaImage::new(1, 1))));
        assert_eq!(scene.button(scene.origin + point(px(2.), px(45.))), None);
        assert!(scene.hardware_frames().next().is_none());
        let mut picture = Picture {
            timing: None,
            width: 600,
            height: 300,
            turns: 1,
            stripes: Vec::new(),
        };
        assert_eq!(scene.live_screen(Some(&picture)), None);
        scene.device.pose.standby = None;
        assert_eq!(scene.live_screen(Some(&picture)), Some(scene.screen()));
        picture.turns = 3;
        assert_eq!(scene.live_screen(Some(&picture)), None);
        picture.turns = 1;
        picture.width = 500;
        assert_eq!(scene.live_screen(Some(&picture)), None);
    }
}
