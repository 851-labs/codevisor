use super::*;

fn frame(header: [u32; 3], bytes: &[u8]) -> Vec<u8> {
    let mut message = header.map(u32::to_le_bytes).concat();
    message.extend_from_slice(bytes);
    message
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
