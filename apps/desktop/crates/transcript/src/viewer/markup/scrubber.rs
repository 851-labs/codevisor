use super::{Background, I, Markup, Phase, control};
use desktop_media::preview::{Snapshot, VideoFrame, VideoTime};
use desktop_ui::{muted, row, run_in};
use gpui::{Context, Div, Entity, Task, Window, prelude::*, px};
use gpui_component::{
    Disableable,
    slider::{Slider, SliderEvent, SliderState},
};

pub(super) struct Scrubber {
    slider: Entity<SliderState>,
    requested: Option<VideoTime>,
    task: Option<Task<()>>,
}

impl Scrubber {
    pub(super) fn new(video: &VideoFrame, window: &mut Window, cx: &mut Context<Markup>) -> Self {
        let length = video.duration().seconds() as f32;
        let slider = cx.new(|_| {
            SliderState::new()
                .min(0.)
                .max(length)
                .step(0.01_f32.min(length / 100.))
                .default_value(video.position().seconds() as f32)
        });
        cx.subscribe_in(&slider, window, |editor, _, event, window, cx| {
            if let SliderEvent::Change(value) = event
                && let Some(time) = editor
                    .video()
                    .and_then(|video| video.at(f64::from(value.end())))
            {
                editor.seek(time, window, cx);
            }
        })
        .detach();
        Self {
            slider,
            requested: None,
            task: None,
        }
    }

    pub(super) fn seeking(&self) -> bool {
        self.requested.is_some()
    }

    fn show(&self, time: VideoTime, window: &mut Window, cx: &mut Context<Markup>) {
        self.slider.update(cx, |slider, cx| {
            slider.set_value(time.seconds() as f32, window, cx)
        });
    }
}

impl Markup {
    pub(super) fn video(&self) -> Option<&VideoFrame> {
        let Background::Captured(snapshot) = &self.background else {
            return None;
        };
        snapshot.video.as_ref()
    }

    pub(super) fn video_controls(&self, cx: &Context<Self>) -> Option<Div> {
        let video = self.video()?;
        let scrubber = self.scrubber.as_ref()?;
        let position = scrubber.requested.unwrap_or_else(|| video.position());
        let disabled = self.exporting.is_some();
        let step = |forward| {
            let button = if forward {
                control("frame-forward", "Next Frame", I::StepForward, cx)
            } else {
                control("frame-back", "Previous Frame", I::StepBack, cx)
            };
            button
                .disabled(disabled || scrubber.seeking() || video.adjacent(forward).is_none())
                .on_click(cx.listener(move |editor, _, window, cx| {
                    if editor.scrubber.as_ref().is_some_and(|s| !s.seeking())
                        && let Some(time) = editor.video().and_then(|v| v.adjacent(forward))
                    {
                        editor.seek(time, window, cx);
                    }
                }))
        };
        let stepping = video.adjacent(false).is_some() || video.adjacent(true).is_some();
        let controls = row()
            .w_full()
            .max_w(px(660.))
            .min_w_0()
            .gap(px(8.))
            .px(px(12.))
            .pt(px(6.))
            .when(stepping, |controls| controls.child(step(false)))
            .child(muted(position.label(), cx).text_size(px(12.)))
            .child(
                gpui::div().flex_1().min_w_0().child(
                    Slider::new(&scrubber.slider)
                        .accessibility_label("Video position")
                        .disabled(disabled),
                ),
            )
            .child(muted(video.duration().label(), cx).text_size(px(12.)))
            .when(stepping, |controls| controls.child(step(true)));
        Some(row().w_full().flex_none().justify_center().child(controls))
    }

    fn seek(&mut self, time: VideoTime, window: &mut Window, cx: &mut Context<Self>) {
        if self.exporting.is_some() || self.drawing.active() {
            return;
        }
        let Some(current) = self.video().map(VideoFrame::position) else {
            return;
        };
        let Some(scrubber) = self.scrubber.as_mut() else {
            return;
        };
        scrubber.show(time, window, cx);
        scrubber.requested = (time != current).then_some(time);
        self.error = None;
        self.request_frame(window, cx);
        cx.notify();
    }

    fn request_frame(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(scrubber) = &self.scrubber else {
            return;
        };
        let Some(requested) = scrubber.requested else {
            return;
        };
        if scrubber.task.is_some() {
            return;
        }
        let Some(capture) = self.video().and_then(|video| video.capture(requested)) else {
            self.seek_failed(window, cx);
            return;
        };
        let work = run_in(
            window,
            cx,
            capture.render(),
            move |editor, result, window, cx| {
                let Some(scrubber) = &mut editor.scrubber else {
                    return;
                };
                scrubber.task = None;
                if scrubber.requested != Some(requested) {
                    editor.request_frame(window, cx);
                    return;
                }
                scrubber.requested = None;
                if editor.active_add(cx).is_none() || editor.exporting.is_some() {
                    return;
                }
                match result {
                    Ok(snapshot)
                        if snapshot.video.as_ref().map(VideoFrame::position) == Some(requested) =>
                    {
                        editor.install_frame(snapshot, cx);
                    }
                    _ => editor.seek_failed(window, cx),
                }
            },
        );
        if let Some(scrubber) = &mut self.scrubber {
            scrubber.task = Some(work);
        }
    }

    fn seek_failed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(time) = self.video().map(VideoFrame::position)
            && let Some(scrubber) = &mut self.scrubber
        {
            scrubber.requested = None;
            scrubber.show(time, window, cx);
        }
        self.error = Some("Couldn’t load that frame. Try another position.".into());
    }

    fn install_frame(&mut self, snapshot: Snapshot, cx: &mut Context<Self>) {
        if let Some(owner) = self.owner.upgrade()
            && let Some(viewer) = owner.read(cx).media.viewer.as_ref()
            && let Phase::Media(media) = &viewer.phase
            && let Some(video) = &snapshot.video
        {
            media.read(cx).show_frame(video);
        }
        if let Background::Captured(previous) = &mut self.background {
            cx.drop_image(std::mem::replace(previous, snapshot).image, None);
        }
        self.error = None;
    }
}
