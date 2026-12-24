use crate::{ScreenPane, session::Command};
use gpui::{Bounds, Context, Pixels, Task};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Mode {
    size: (u16, u16),
    scale: Option<u8>,
}

#[derive(Default)]
pub(crate) struct Resolution {
    pub enabled: bool,
    desired: Option<Mode>,
    applied: Option<Mode>,
    delay: Option<Task<()>>,
}

impl Resolution {
    pub fn pause(&mut self) {
        self.delay = None;
        self.desired = None;
    }
    pub fn reset(&mut self) {
        self.pause();
        self.applied = None;
    }

    pub fn scale(&self) -> Option<u8> {
        self.applied.and_then(|mode| mode.scale)
    }

    pub fn label(&self, bps: Option<f64>) -> &'static str {
        if !self.enabled {
            return "Fixed size";
        }
        match self.scale() {
            Some(2) => "Dynamic · 2×",
            Some(1) if bps.is_some_and(|rate| rate < 15e6) => "Dynamic · 1× (slow link)",
            Some(_) => "Dynamic · 1×",
            None => "Dynamic",
        }
    }
}

fn dynamic_scale(previous: Option<u8>, backing: f32, bps: Option<f64>) -> u8 {
    if backing < 2. {
        return 1;
    }
    match (previous, bps) {
        (scale, None) => scale.unwrap_or(2),
        (Some(1), Some(rate)) if rate <= 25e6 => 1,
        (_, Some(rate)) if rate < 15e6 => 1,
        _ => 2,
    }
}

fn size(width: f32, height: f32, scale: u8, vnc: bool) -> (u16, u16) {
    let width = (width * f32::from(scale)).round().max(1.);
    let height = (height * f32::from(scale)).round().max(1.);
    if !vnc {
        let grow = (800. / width).max(600. / height).max(1.);
        let factor = grow.min(1920. / width).min(1080. / height);
        let even = |v: f32, min: f32, max: f32| ((v * factor).round().clamp(min, max) as u16) & !1;
        return (even(width, 800., 1920.), even(height, 600., 1080.));
    }
    let width = width.clamp(320., 8192.);
    let height = height.clamp(240., 8192.);
    let factor = (8_294_400_f64 / (width as f64 * height as f64))
        .sqrt()
        .min(1.);
    (
        (width as f64 * factor) as u16,
        (height as f64 * factor) as u16,
    )
}

impl ScreenPane {
    pub(crate) fn set_dynamic(
        &mut self,
        enable: bool,
        fixed_scale: Option<u8>,
        cx: &mut Context<Self>,
    ) {
        if self.resolution.enabled == enable {
            return;
        }
        self.resolution.enabled = enable;
        self.remember(crate::preferences::Change::Resolution(enable));
        if !enable && self.resolution.applied.is_some() {
            let restore = self.resolution.scale() == Some(2) && fixed_scale.is_none();
            self.send(Command::Resize(None, restore.then_some(1)));
        }
        self.resolution.reset();
        cx.notify();
    }

    pub(crate) fn resize_to(&mut self, area: Bounds<Pixels>, backing: f32, cx: &mut Context<Self>) {
        if area.size.width <= gpui::px(0.) || area.size.height <= gpui::px(0.) {
            return;
        }
        let vnc = self.view.provider == "VNC";
        let scalable = vnc && self.view.display().is_some_and(|d| d.scales.contains(&2));
        let scale = scalable.then(|| {
            dynamic_scale(
                self.resolution.desired.and_then(|mode| mode.scale),
                backing,
                self.view.metrics.link_bps,
            )
        });
        let mode = Mode {
            size: size(
                area.size.width.into(),
                area.size.height.into(),
                scale.unwrap_or(1),
                vnc,
            ),
            scale,
        };
        if self.resolution.desired == Some(mode) {
            return;
        }
        self.resolution.desired = Some(mode);
        self.resolution.delay = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(400))
                .await;
            let _ = weak.update(cx, |p, cx| {
                if !p.resolution.enabled || !p.view.resizable || p.resolution.desired != Some(mode)
                {
                    return;
                }
                if p.resolution.applied != Some(mode) {
                    p.send(Command::Resize(Some(mode.size), mode.scale));
                    p.resolution.applied = Some(mode);
                }
                cx.notify();
            });
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn high_density_tracks_measured_bandwidth_without_flapping() {
        assert_eq!(dynamic_scale(None, 2., None), 2);
        assert_eq!(dynamic_scale(Some(2), 2., Some(15e6)), 2);
        assert_eq!(dynamic_scale(Some(2), 2., Some(14.9e6)), 1);
        assert_eq!(dynamic_scale(Some(1), 2., Some(25e6)), 1);
        assert_eq!(dynamic_scale(Some(1), 2., Some(25.1e6)), 2);
        assert_eq!(dynamic_scale(Some(2), 1.5, Some(100e6)), 1);
    }

    #[test]
    fn host_and_decoder_limits_preserve_the_pane_aspect_ratio_where_possible() {
        assert_eq!(size(1280., 720., 2, true), (2560, 1440));
        assert_eq!(size(640., 480., 1, false), (800, 600));
        assert_eq!(size(2560., 1440., 1, false), (1920, 1080));
        assert_eq!(size(1001., 801., 1, false), (1000, 800));
        assert_eq!(size(10., 20., 1, true), (320, 240));
        assert_eq!(size(2560., 1440., 2, true), (3840, 2160));
        for w in [100., 320., 1200., 1400., 3440., 4100., 7680.] {
            for h in [200., 360., 900., 1200., 2160., 5000.] {
                let (width, height) = size(w, h, 2, true);
                assert!((320..=8192).contains(&width));
                assert!((240..=8192).contains(&height));
                assert!(u32::from(width) * u32::from(height) <= 8_294_400);
            }
        }
    }
}
