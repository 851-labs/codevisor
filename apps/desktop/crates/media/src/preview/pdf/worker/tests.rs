use super::*;

fn frame(header: [u32; 3], bytes: &[u8]) -> Vec<u8> {
    let mut message = header.map(u32::to_le_bytes).concat();
    message.extend_from_slice(bytes);
    message
}

#[tokio::test]
async fn initial_preview_requires_a_bounded_size_for_every_page_before_pixels() {
    let edge = super::super::PREVIEW_EDGE;
    let old = frame([2, 1, 1], &[0; 4]);
    assert!(response(old.as_slice(), 0, edge).await.is_err());
    let reply = |size: [f32; 2]| {
        let mut data = frame([2, 1, 1], &[]);
        data.extend([612_f32, 792.].map(f32::to_le_bytes).concat());
        data.extend(size.map(f32::to_le_bytes).concat());
        data.extend([0; 4]);
        data
    };
    for size in [
        [0., 100.],
        [72., f32::NAN],
        [14401., 10.],
        [f32::INFINITY, 10.],
    ] {
        assert!(response(reply(size).as_slice(), 0, edge).await.is_err());
    }
    assert!(
        response(reply([600., 800.]).as_slice(), 0, edge)
            .await
            .is_ok()
    );
}

#[test]
fn worker_ignores_truncated_oversized_or_unframed_data() {
    let pdf = raster::tests::document(&[""], &[]);
    let size = pdf.len() as u32;
    for data in [
        vec![],
        frame([u32::MAX, 0, 1], b""),
        frame([size, 0, 0], &pdf),
        frame([size, 0, MAX_EDGE + 1], &pdf),
        frame([size, MAX_PAGES as u32, 1], &pdf),
        frame([size, 0, 1], &pdf[..pdf.len() - 1]),
        frame([size, 0, 1], &[pdf.as_slice(), b"trailing"].concat()),
        frame([5, 0, 1], b"other"),
    ] {
        let mut output = Vec::new();
        assert!(serve(data.as_slice(), &mut output).is_err());
        assert!(output.is_empty());
    }
}

#[tokio::test]
async fn preview_sizes_follow_rotations_and_crops_without_loading_other_page_content() {
    let pdf = raster::tests::document(
        &[
            "",
            "/Rotate 90 /CropBox [5 50 245 450]",
            "/MediaBox [0 0 0 800]",
            "/Contents 70 0 R",
        ],
        &[],
    );
    let first = render(pdf.clone(), 0, super::super::PREVIEW_EDGE)
        .await
        .unwrap();
    assert_eq!(
        first.sizes,
        [[600., 800.], [400., 240.], [600., 800.], [600., 800.]]
    );
    for (index, edge) in [(0, 160), (1, super::super::PREVIEW_EDGE), (0, MAX_EDGE)] {
        assert!(
            render(pdf.clone(), index, edge)
                .await
                .unwrap()
                .sizes
                .is_empty()
        );
    }
}

#[tokio::test]
async fn parent_requires_one_exact_bounded_image_and_the_requested_page() {
    let pixel = [3, 2, 1, 255];
    for data in [
        frame([1, 1, 1], &pixel),
        frame([MAX_PAGES as u32 + 1, 1, 1], &pixel),
        frame([2, u32::MAX, u32::MAX], &[]),
        frame([2, 1, 0], &[]),
        frame([2, 1, 2], &[255; 8]),
        frame([2, 1, 1], &pixel[..3]),
        frame([2, 1, 1], &[0; 5]),
    ] {
        assert!(response(data.as_slice(), 1, 1).await.is_err());
    }
    let page = response(frame([2, 1, 1], &pixel).as_slice(), 1, 1)
        .await
        .unwrap();
    assert_eq!(page.count, 2);
    assert_eq!(page.image.as_bytes(0).unwrap(), &pixel);
}
