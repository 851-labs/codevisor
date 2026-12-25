use super::{
    DeviceFile, Kind, Phase, VideoFrame, Viewer, load,
    platform::{Media, Staged},
    video::{Time, position::Timing},
};
use anyhow::{Context as _, Result, ensure};
use gpui::RenderImage;
use image::{Frame, RgbaImage};
use std::{ffi::c_void, ptr, sync::Arc, time::Duration};
use tokio::{sync::Semaphore, time::timeout};

const MAX_SIDE: u32 = 4000;
const POSTER_SIDE: u32 = 480;
const TIMEOUT: Duration = Duration::from_secs(30);
static POSTERS: Semaphore = Semaphore::const_new(2);
static SNAPSHOTS: Semaphore = Semaphore::const_new(2);
static REQUESTS: Semaphore = Semaphore::const_new(64);

pub struct Capture {
    source: Arc<Staged>,
    target: Target,
}

pub struct Snapshot {
    pub image: Arc<RenderImage>,
    pub context: String,
    pub video: Option<VideoFrame>,
}

enum Target {
    Page(u32),
    Frame(Time, Time),
}

impl Viewer {
    pub fn visible_pdf_pages(&self) -> Vec<u32> {
        match &self.phase {
            Phase::Native(view) => view.visible_pages(),
            _ => Vec::new(),
        }
    }

    pub fn capture(&self, page: Option<u32>) -> Option<Capture> {
        match &self.phase {
            Phase::Native(view) => view.capture(page),
            _ => None,
        }
    }
}

impl Capture {
    pub(super) fn page(source: Arc<Staged>, index: u32) -> Self {
        Self {
            source,
            target: Target::Page(index),
        }
    }

    pub(super) fn frame(source: Arc<Staged>, time: Time, duration: Time) -> Self {
        Self {
            source,
            target: Target::Frame(time, duration),
        }
    }

    pub async fn render(self) -> Result<Snapshot> {
        timeout(TIMEOUT, async move {
            let slot = SNAPSHOTS.acquire().await?;
            tokio::task::spawn_blocking(move || {
                let _slot = slot;
                self.draw(MAX_SIDE, true)
            })
            .await?
        })
        .await?
    }

    fn draw(self, edge: u32, exact: bool) -> Result<Snapshot> {
        let mut bitmap = Bitmap { edge, image: None };
        let output = ptr::from_mut(&mut bitmap).cast();
        let mut video = None;
        let context = match (&self.source.media, self.target) {
            (Media::Pdf(data), Target::Page(index)) => {
                let ok =
                    unsafe { cv_inspector_pdf_page(data.ptr(), index, edge, output, allocate) };
                ensure!(ok, "Couldn’t capture this page.");
                format!("page {}", u64::from(index) + 1)
            }
            (Media::Video(asset), Target::Frame(request, duration)) => {
                let mut time = request;
                let mut timing = Timing {
                    duration,
                    ..Timing::default()
                };
                let info = if exact {
                    ptr::from_mut(&mut timing)
                } else {
                    ptr::null_mut()
                };
                let ok = unsafe {
                    cv_inspector_frame(asset.ptr(), &mut time, info, exact, edge, output, allocate)
                };
                ensure!(ok, "Couldn’t capture this frame.");
                if exact {
                    video = VideoFrame::new(self.source.clone(), request, timing);
                }
                time.context().context("Invalid frame time")?
            }
            _ => anyhow::bail!("Invalid capture"),
        };
        let image = bitmap.image.context("Missing image")?;
        let image = Arc::new(RenderImage::new([Frame::new(image)]));
        Ok(Snapshot {
            image,
            context,
            video,
        })
    }
}

pub(super) async fn poster(file: &DeviceFile, kind: Kind, edge: u32) -> Result<Arc<RenderImage>> {
    let name = file.poster_name(kind).context("Invalid poster source")?;
    let _request = REQUESTS.try_acquire()?;
    timeout(TIMEOUT, async move {
        let slot = POSTERS.acquire().await?;
        let input = file.preview_input(kind).await?;
        let path = load::stage_device(input, name, kind).await?;
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            let source = Arc::new(Staged::read(path, kind)?);
            let capture = match kind {
                Kind::Pdf => Capture::page(source, 0),
                Kind::Video => Capture::frame(
                    source,
                    Time {
                        value: 60,
                        scale: 600,
                    },
                    Time::default(),
                ),
                _ => anyhow::bail!("Invalid poster type"),
            };
            capture.draw(edge.min(POSTER_SIDE), false).map(|s| s.image)
        })
        .await?
    })
    .await?
}

struct Bitmap {
    edge: u32,
    image: Option<RgbaImage>,
}

type Allocate = unsafe extern "C" fn(*mut c_void, u32, u32) -> *mut u8;

unsafe extern "C" fn allocate(output: *mut c_void, width: u32, height: u32) -> *mut u8 {
    let bitmap = unsafe { &mut *output.cast::<Bitmap>() };
    let allowed = 1..=bitmap.edge.min(MAX_SIDE);
    if bitmap.image.is_some() || !allowed.contains(&width) || !allowed.contains(&height) {
        return ptr::null_mut();
    }
    let pixels = bitmap.image.insert(RgbaImage::new(width, height));
    pixels.as_mut_ptr()
}

unsafe extern "C" {
    fn cv_inspector_pdf_page(
        data: *mut c_void,
        index: u32,
        edge: u32,
        output: *mut c_void,
        allocate: Allocate,
    ) -> bool;
    fn cv_inspector_frame(
        asset: *mut c_void,
        time: *mut Time,
        timing: *mut Timing,
        exact: bool,
        edge: u32,
        output: *mut c_void,
        allocate: Allocate,
    ) -> bool;
}
