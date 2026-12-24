use super::wave;
use anyhow::{Context as _, Result, ensure};
use objc2::{
    class, msg_send,
    rc::{Retained, autoreleasepool},
    runtime::{AnyClass, AnyObject},
};
use objc2_foundation::NSString;
use std::{path::Path, ptr};

#[link(name = "AVFAudio", kind = "framework")]
unsafe extern "C" {}

const PCM_INT16: usize = 3;
const BUFFER_FRAMES: u32 = 8192;
const UNREADABLE: &str = "Couldn’t read this audio file. Try another sound.";
const CONVERSION_FAILED: &str = "Couldn’t convert this audio file. Try another sound.";

pub(super) fn convert(source: &Path, destination: &Path) -> Result<()> {
    autoreleasepool(|_| {
        let file = AnyClass::get(c"AVAudioFile").context(CONVERSION_FAILED)?;
        let reader = open(file, source)?;
        let format: Retained<AnyObject> = unsafe { msg_send![&reader, processingFormat] };
        let rate: f64 = unsafe { msg_send![&format, sampleRate] };
        let channels: u32 = unsafe { msg_send![&format, channelCount] };
        let frames: i64 = unsafe { msg_send![&reader, length] };
        ensure!(
            (1.0..=384_000.0).contains(&rate) && matches!(channels, 1 | 2),
            UNREADABLE
        );
        ensure!(frames > 0, wave::EMPTY);
        let limit = rate * f64::from(wave::MAX_SECONDS);
        ensure!(frames as f64 <= limit, wave::TOO_LONG);

        let writer = create(file, destination, &format)?;
        let buffer: Option<Retained<AnyObject>> = unsafe {
            msg_send![
                msg_send![class!(AVAudioPCMBuffer), alloc],
                initWithPCMFormat: &*format,
                frameCapacity: BUFFER_FRAMES,
            ]
        };
        let buffer = buffer.context(CONVERSION_FAILED)?;
        copy_frames(&reader, &writer, &buffer, limit)
    })
}

fn url(path: &Path) -> Result<Retained<AnyObject>> {
    let path = NSString::from_str(path.to_str().context(UNREADABLE)?);
    Ok(unsafe { msg_send![class!(NSURL), fileURLWithPath: &*path] })
}

fn open(class: &AnyClass, source: &Path) -> Result<Retained<AnyObject>> {
    let url = url(source)?;
    let reader: Option<Retained<AnyObject>> = unsafe {
        msg_send![
            msg_send![class, alloc],
            initForReading: &*url,
            commonFormat: PCM_INT16,
            interleaved: true,
            error: ptr::null_mut::<*mut AnyObject>(),
        ]
    };
    reader.context(UNREADABLE)
}

fn create(class: &AnyClass, destination: &Path, format: &AnyObject) -> Result<Retained<AnyObject>> {
    let url = url(destination)?;
    let settings: Retained<AnyObject> = unsafe { msg_send![format, settings] };
    let writer: Option<Retained<AnyObject>> = unsafe {
        msg_send![
            msg_send![class, alloc],
            initForWriting: &*url,
            settings: &*settings,
            commonFormat: PCM_INT16,
            interleaved: true,
            error: ptr::null_mut::<*mut AnyObject>(),
        ]
    };
    writer.context(CONVERSION_FAILED)
}

fn copy_frames(
    reader: &AnyObject,
    writer: &AnyObject,
    buffer: &AnyObject,
    limit: f64,
) -> Result<()> {
    let mut total = 0;
    loop {
        let read: bool = unsafe {
            msg_send![reader, readIntoBuffer: buffer, error: ptr::null_mut::<*mut AnyObject>()]
        };
        ensure!(read, UNREADABLE);
        let frames: u32 = unsafe { msg_send![buffer, frameLength] };
        if frames == 0 {
            break;
        }
        total += frames;
        ensure!(f64::from(total) <= limit, wave::TOO_LONG);
        let wrote: bool = unsafe {
            msg_send![writer, writeFromBuffer: buffer, error: ptr::null_mut::<*mut AnyObject>()]
        };
        ensure!(wrote, CONVERSION_FAILED);
    }
    ensure!(total > 0, wave::EMPTY);
    Ok(())
}
