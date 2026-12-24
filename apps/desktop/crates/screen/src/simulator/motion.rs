use super::{DeviceState, Face};
use crate::{
    ScreenPane,
    session::{Command, Picture, Snapshot},
};
use image::{RgbaImage, imageops};
use serde_json::json;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Clone)]
pub(super) struct Still {
    pub face: Arc<Face>,
    pub picture: Arc<Picture>,
}

#[derive(Default)]
pub(super) struct Motion {
    pinned: Option<(Instant, Arc<Picture>)>,
    previous: Option<Still>,
    transition: Option<Transition>,
    waking: Option<Wake>,
}

struct Transition {
    start: Instant,
    duration: Duration,
    from: f32,
    to: f32,
    changing_screen: bool,
}

#[derive(Default)]
pub(super) struct Pose {
    pub hinge: Option<f32>,
    pub held: usize,
    pub other: Option<Still>,
    pub standby: Option<Arc<Picture>>,
    pub animating: bool,
}

struct Wake {
    start: Instant,
    last: Option<(Instant, f32)>,
    standby: Arc<Picture>,
}

fn hinge(state: &DeviceState) -> Option<f32> {
    match state.posture.as_deref()? {
        "closed" => Some(0.),
        "book" => Some(130.),
        "open" => Some(180.),
        _ => None,
    }
}

impl Transition {
    fn progress(&self, now: Instant) -> f32 {
        (now.duration_since(self.start).as_secs_f32() / self.duration.as_secs_f32()).min(1.)
    }

    fn angle(&self, now: Instant) -> f32 {
        let t = self.progress(now);
        let bezier = |x: f32, a: f32, b: f32| {
            3. * (1. - x) * (1. - x) * x * a + 3. * (1. - x) * x * x * b + x * x * x
        };
        let (mut lo, mut hi) = (0., 1.);
        for _ in 0..12 {
            let x = (lo + hi) / 2.;
            if bezier(x, 0.45, 0.2) < t {
                lo = x;
            } else {
                hi = x;
            }
        }
        self.from + (self.to - self.from) * bezier((lo + hi) / 2., 0., 1.)
    }
}

impl Wake {
    fn waiting(&self, now: Instant) -> bool {
        now.duration_since(self.start) < Duration::from_millis(1200)
            && self
                .last
                .is_none_or(|(at, _)| now.duration_since(at) < Duration::from_millis(120))
    }

    fn settled(&mut self, now: Instant, brightness: f32) -> bool {
        if !self.waiting(now) {
            return true;
        }
        if brightness <= 22. {
            self.last = None;
            return false;
        }
        self.last
            .replace((now, brightness))
            .is_some_and(|(_, v)| (v - brightness).abs() < 1.5)
    }
}

impl ScreenPane {
    pub(super) fn posture(&mut self, name: &str) {
        let state = &self.view.device;
        if state.posture.as_deref() == Some(name)
            || !state.postures.iter().any(|posture| posture == name)
            || !self.device_controls().is_some_and(|controls| controls.live)
        {
            return;
        }
        if self.try_send(Command::Simulator(json!({"posture":{"_0":name}}))) {
            self.sim.motion.pinned = self.view.picture.clone().map(|pic| (Instant::now(), pic));
        }
    }

    pub(crate) fn observe_posture(&mut self, next: &Snapshot) {
        let motion = &mut self.sim.motion;
        if !next.live() {
            *motion = Motion::default();
            return;
        }
        let now = Instant::now();
        let old = &self.view;
        if (old.device.posture != next.device.posture || old.device.display != next.device.display)
            && let (Some(from), Some(to)) = (hinge(&old.device), hinge(&next.device))
        {
            let changing_screen = old.device.display != next.device.display;
            let from = motion
                .transition
                .as_ref()
                .map_or(from, |change| change.angle(now));
            motion.transition = Some(Transition {
                start: now,
                duration: Duration::from_millis(if changing_screen { 500 } else { 350 }),
                from,
                to,
                changing_screen,
            });
            if changing_screen && let Some(face) = &self.sim.face {
                motion.switch(face, old, &next.device, now);
            }
        }
        if let Some(wake) = &mut motion.waking
            && let Some(picture) = &next.picture
            && old
                .picture
                .as_ref()
                .is_none_or(|p| !Arc::ptr_eq(p, picture))
            && picture.turns == next.device.turns()
            && let Some(face) = self
                .sim
                .profile
                .as_ref()
                .and_then(|p| p.current(&next.device))
            && face.matches_raw(picture)
            && wake.settled(now, brightness(&sample(picture)))
        {
            motion.waking = None;
        }
        if motion
            .waking
            .as_ref()
            .is_some_and(|wake| !wake.waiting(now))
        {
            motion.waking = None;
        }
        if motion
            .pinned
            .as_ref()
            .is_some_and(|(at, _)| now.duration_since(*at) > Duration::from_secs(3))
        {
            motion.pinned = None;
        }
    }
}

impl Motion {
    fn switch(&mut self, face: &Arc<Face>, old: &Snapshot, next: &DeviceState, now: Instant) {
        let pinned = self
            .pinned
            .take()
            .filter(|(at, _)| now.duration_since(*at) < Duration::from_secs(3))
            .map(|(_, p)| p);
        let Some(picture) = pinned
            .or_else(|| old.picture.clone())
            .filter(|p| face.matches(p, old.device.turns()))
        else {
            return;
        };
        let standby = self
            .previous
            .as_ref()
            .filter(|s| {
                Some(&s.face.name) == next.display.as_ref() && s.picture.turns == next.turns()
            })
            .map(|s| s.picture.clone())
            .unwrap_or_else(|| Arc::new(Picture::single(imageops::blur(&sample(&picture), 1.2))));
        self.previous = Some(Still {
            face: face.clone(),
            picture,
        });
        self.waking = Some(Wake {
            start: now,
            last: None,
            standby,
        });
    }

    pub fn pose(&self, state: &DeviceState) -> Pose {
        let now = Instant::now();
        let active = self.transition.as_ref().filter(|t| t.progress(now) < 1.);
        let wake = self.waking.as_ref().filter(|w| w.waiting(now));
        Pose {
            hinge: active.map(|t| t.angle(now)).or_else(|| hinge(state)),
            held: state.held(),
            other: active
                .filter(|t| t.changing_screen)
                .and(self.previous.clone()),
            standby: wake.map(|w| w.standby.clone()),
            animating: active.is_some() || wake.is_some(),
        }
    }
}

fn sample(picture: &Picture) -> RgbaImage {
    let mut grid = RgbaImage::new(16, 16);
    let mut start = 0;
    let sideways = picture.turns % 2 == 1;
    for image in &picture.stripes {
        let size = image.size(0);
        let (w, h) = (size.width.0 as u32, size.height.0 as u32);
        let length = if sideways { w } else { h };
        let offset = if matches!(picture.turns, 1 | 2) {
            picture.height - start - length
        } else {
            start
        };
        start += length;
        let Some(data) = image.as_bytes(0) else {
            continue;
        };
        for (x, y, p) in grid.enumerate_pixels_mut() {
            let across = (2 * if sideways { y } else { x } + 1) * picture.width / 32;
            let along = (2 * if sideways { x } else { y } + 1) * picture.height / 32;
            if !(offset..offset + length).contains(&along) {
                continue;
            }
            let (x, y) = if sideways {
                (along - offset, across)
            } else {
                (across, along - offset)
            };
            let at = ((y * w + x) * 4) as usize;
            if let Some(pixel) = data.get(at..at + 4) {
                p.0.copy_from_slice(pixel);
            }
        }
    }
    grid
}

fn brightness(grid: &RgbaImage) -> f32 {
    grid.pixels()
        .map(|p| 0.0722 * f32::from(p[0]) + 0.7152 * f32::from(p[1]) + 0.2126 * f32::from(p[2]))
        .sum::<f32>()
        / 256.
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn samples_follow_uneven_video_bands_in_every_orientation() {
        let pixels = RgbaImage::from_fn(32, 48, |x, y| image::Rgba([x as u8, y as u8, 0, 255]));
        for (turns, expected) in [
            (0, pixels.clone()),
            (1, imageops::rotate90(&pixels)),
            (2, imageops::rotate180(&pixels)),
            (3, imageops::rotate270(&pixels)),
        ] {
            let stripes = [(0, 6), (6, 27), (33, 15)]
                .into_iter()
                .map(|(y, h)| {
                    let strip = imageops::crop_imm(&pixels, 0, y, 32, h).to_image();
                    crate::session::turned_image(&crate::session::render_image(strip), turns)
                })
                .collect();
            let grid = sample(&Picture {
                timing: None,
                width: 32,
                height: 48,
                turns,
                stripes,
            });
            for (x, y, pixel) in grid.enumerate_pixels() {
                let column = (2 * x + 1) * expected.width() / 32;
                let row = (2 * y + 1) * expected.height() / 32;
                assert_eq!(
                    pixel,
                    expected.get_pixel(column, row),
                    "turn {turns} at {x},{y}"
                );
            }
        }
    }

    #[test]
    fn a_new_screen_ignores_dark_frames_and_waits_for_a_stable_image_or_timeout() {
        let start = Instant::now();
        let picture = Picture::single(RgbaImage::from_pixel(8, 12, image::Rgba([80, 80, 80, 255])));
        let value = brightness(&sample(&picture));
        assert!((value - 80.).abs() < 0.01);
        let mut wake = Wake {
            start,
            last: None,
            standby: Arc::new(picture),
        };
        assert!(!wake.settled(start, 8.));
        assert!(!wake.settled(start, 40.));
        assert!(!wake.settled(start, value));
        assert!(wake.settled(start, 81.));
        assert!(!wake.waiting(start + Duration::from_millis(121)));
        wake.last = None;
        assert!(!wake.waiting(start + Duration::from_millis(1200)));
    }

    #[test]
    fn folding_uses_the_host_posture_limits_and_reversible_easing() {
        let start = Instant::now();
        let half = Duration::from_millis(250);
        let t = Transition {
            start,
            duration: half * 2,
            from: 0.,
            to: 180.,
            changing_screen: true,
        };
        assert!(t.angle(start) < 0.01);
        assert!(t.angle(start + half) > 90.);
        assert!((t.angle(start + half * 3) - 180.).abs() < 0.01);
    }
}
