use super::{Selection, prepare};
use gpui::ImageFormat;
use image::ImageEncoder;
use tokio::sync::oneshot;

fn pending(limit: usize, remaining: usize) -> (Selection, oneshot::Receiver<Option<String>>) {
    let (done, result) = oneshot::channel();
    (
        Selection {
            items: Vec::new(),
            remaining,
            limit,
            done: Some(done),
        },
        result,
    )
}

fn png() -> Vec<u8> {
    let mut data = Vec::new();
    image::codecs::png::PngEncoder::new(&mut data)
        .write_image(&[20, 40, 60], 1, 1, image::ExtendedColorType::Rgb8)
        .unwrap();
    data
}

#[test]
fn mixed_selection_keeps_order_and_uses_the_actual_type() {
    let image = png();
    let (mut batch, mut result) = pending(3, image.len() * 2);
    assert!(batch.take(&image));
    assert!(!batch.take(&[]));
    assert!(batch.take(&image));
    batch.finish(Some("2026-01-02 at 03.04.05".into()));
    let stamp = result.try_recv().unwrap().unwrap();
    let photos = prepare(batch.items, &stamp);
    assert_eq!(photos.skipped, 1);
    assert_eq!(photos.images.len(), 2);
    assert_eq!(photos.images[0].0, "Photo 2026-01-02 at 03.04.05 1.png");
    assert_eq!(photos.images[1].0, "Photo 2026-01-02 at 03.04.05 3.png");
    assert_eq!(photos.images[0].1.format, ImageFormat::Png);
    assert_eq!(photos.images[1].1.bytes, image);
}

#[test]
fn cancellation_releases_earlier_images_and_refuses_late_completion() {
    let (mut batch, mut result) = pending(3, 1024);
    assert!(batch.take(&png()));
    batch.finish(None);
    assert!(!batch.take(&png()));
    batch.finish(Some("later".into()));
    assert!(batch.items.is_empty());
    assert_eq!(result.try_recv().unwrap(), None);
}

#[test]
fn over_budget_and_nonphotos_never_become_attachment_data() {
    let image = png();
    let (mut batch, _result) = pending(2, image.len() - 1);
    assert!(!batch.take(&image));
    assert!(batch.take(b"not a photo"));
    assert!(!batch.take(b"ignored"));
    let photos = prepare(batch.items, "today");
    assert_eq!(photos.skipped, 2);
    assert!(photos.images.is_empty());
}

fn imported(bytes: &[u8], budget: usize) -> Option<Vec<u8>> {
    use std::{ffi::c_void, os::unix::ffi::OsStrExt, ptr};

    type Object = *const c_void;
    unsafe extern "C" {
        fn cv_copy_photo(url: Object, remaining: usize) -> Object;
        fn CFDataGetLength(data: Object) -> isize;
        fn CFDataGetBytePtr(data: Object) -> *const u8;
        fn CFURLCreateFromFileSystemRepresentation(
            allocator: Object,
            path: *const u8,
            len: isize,
            directory: u8,
        ) -> Object;
        fn CFRelease(object: Object);
    }

    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("unlabelled");
    std::fs::write(&file, bytes).unwrap();
    let path = file.as_os_str().as_bytes();
    unsafe {
        let url = CFURLCreateFromFileSystemRepresentation(
            ptr::null(),
            path.as_ptr(),
            path.len() as isize,
            0,
        );
        assert!(!url.is_null());
        let data = cv_copy_photo(url, budget);
        CFRelease(url);
        if data.is_null() {
            return None;
        }
        let bytes =
            std::slice::from_raw_parts(CFDataGetBytePtr(data), CFDataGetLength(data) as usize)
                .to_vec();
        CFRelease(data);
        Some(bytes)
    }
}

#[test]
fn native_import_preserves_a_supported_photo_and_rejects_invalid_files() {
    let original = png();
    assert!(imported(b"Text content", 512).is_none());
    assert!(imported(&original, original.len() - 1).is_none());
    let bytes = imported(&original, original.len()).unwrap();
    assert_eq!(bytes, original);
    let photos = prepare(vec![bytes], "2026-01-02 at 03.04.05");
    assert_eq!(photos.images[0].0, "Photo 2026-01-02 at 03.04.05.png");
}

#[test]
fn native_conversion_makes_an_unsupported_raster_viewable_and_respects_the_output_limit() {
    let mut bmp = Vec::new();
    image::codecs::bmp::BmpEncoder::new(&mut bmp)
        .write_image(&[219, 24, 18], 1, 1, image::ExtendedColorType::Rgb8)
        .unwrap();
    assert!(imported(&bmp, bmp.len()).is_none());
    let converted = imported(&bmp, 8192).unwrap();
    let photos = prepare(vec![converted], "2026-01-02 at 03.04.05");
    assert_eq!(photos.images.len(), 1);
    let pixel = image::load_from_memory(&photos.images[0].1.bytes)
        .unwrap()
        .into_rgb8();
    assert_eq!(pixel.dimensions(), (1, 1));
    let [red, green, blue] = pixel.get_pixel(0, 0).0;
    assert!(red > 200 && green < 35 && blue < 35);
}
