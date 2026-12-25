use super::{
    Capture, Phase, Viewer,
    platform::Staged,
    video::{Time, position::Timing},
};
use std::sync::Arc;

pub struct VideoFrame {
    source: Arc<Staged>,
    position: Time,
    timing: Timing,
}

impl VideoFrame {
    pub(super) fn new(source: Arc<Staged>, position: Time, timing: Timing) -> Option<Self> {
        position.before(timing.duration).then_some(Self {
            source,
            position,
            timing,
        })
    }

    pub fn position(&self) -> Time {
        self.position
    }

    pub fn duration(&self) -> Time {
        self.timing.duration
    }

    pub fn at(&self, seconds: f64) -> Option<Time> {
        self.duration().position(seconds)
    }

    pub fn adjacent(&self, forward: bool) -> Option<Time> {
        self.timing.adjacent(self.position, forward)
    }

    pub fn capture(&self, position: Time) -> Option<Capture> {
        position
            .before(self.duration())
            .then(|| Capture::frame(self.source.clone(), position, self.duration()))
    }
}

impl Viewer {
    pub fn show_frame(&self, frame: &VideoFrame) {
        if let Phase::Native(view) = &self.phase {
            view.show_frame(&frame.source, frame.position);
        }
    }
}
