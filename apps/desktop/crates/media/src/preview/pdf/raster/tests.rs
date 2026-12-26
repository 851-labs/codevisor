use super::{Page, render};
use std::{fmt::Write as _, sync::Arc};

#[test]
fn small_vector_pages_have_readable_previews_without_inflating_markup_exports() {
    let pdf = document(&["/MediaBox [0 0 27 36]"], &[]);
    let preview = render(pdf.clone(), 0, super::super::PREVIEW_EDGE).unwrap();
    assert_eq!(size(&preview), (1536, 2048));
    let markup = render(pdf, 0, super::super::MARKUP_EDGE).unwrap();
    assert_eq!(size(&markup), (81, 108));
}

#[test]
fn posters_fit_the_first_page_and_markup_uses_the_selected_rotated_crop() {
    let pdf = document(
        &[
            "/Contents 5 0 R",
            "/CropBox [20 50 40 60] /Rotate 90 /Contents 6 0 R",
        ],
        &[
            ("", "0 0 1 rg 0 0 600 800 re f"),
            ("", "1 0 0 rg 20 50 10 5 re f"),
        ],
    );
    let poster = render(pdf.clone(), 0, 16).unwrap();
    assert_eq!(poster.count, 2);
    assert_eq!(size(&poster), (12, 16));
    assert_eq!(pixel(&poster, 6, 8), [255, 0, 0, 255]);

    let page = render(pdf, 1, 4000).unwrap();
    assert_eq!(size(&page), (30, 60));
    assert_eq!(pixel(&page, 7, 15), [0, 0, 255, 255]);
    assert_eq!(pixel(&page, 22, 15), [255; 4]);
    assert_eq!(pixel(&page, 7, 45), [255; 4]);
}

#[test]
fn split_content_streams_composite_translucent_paint_over_white() {
    let pdf = document(
        &[
            "/MediaBox [0 0 8 4] /Resources << /ExtGState << /Half << /ca 0.5 >> >> >> /Contents [4 0 R 5 0 R]",
        ],
        &[("", "/Half gs 1 0 0 rg 0 0 8 2 re"), ("", "f")],
    );
    let page = render(pdf, 0, 8).unwrap();
    assert_eq!(pixel(&page, 4, 0), [255; 4]);
    let [blue, green, red, alpha] = pixel(&page, 4, 3);
    assert_eq!((red, alpha), (255, 255));
    assert_eq!(blue, green);
    assert!((127..=128).contains(&blue));
}

#[test]
fn blank_pages_are_white_but_empty_or_excessive_page_bounds_are_invalid() {
    let pdf = document(
        &[
            "",
            "/MediaBox [0 0 0 800]",
            "/CropBox [600 0 700 80]",
            "/MediaBox [0 0 1000000 800]",
        ],
        &[],
    );
    let blank = render(pdf.clone(), 0, 1).unwrap();
    assert_eq!(size(&blank), (1, 1));
    assert_eq!(pixel(&blank, 0, 0), [255; 4]);
    for index in 1..4 {
        assert!(render(pdf.clone(), index, 16).is_err());
    }
}

#[test]
fn invalid_documents_and_out_of_range_requests_return_static_errors() {
    for data in ["<html>private</html>", "%PDF-1.7\nprivate"] {
        let error = render(Arc::new(data.as_bytes().to_vec()), 0, 8).unwrap_err();
        assert_eq!(error.to_string(), "Couldn’t open this PDF.");
    }
    let empty = render(document(&[], &[]), 0, 8).unwrap_err();
    assert_eq!(empty.to_string(), "This PDF has no pages.");
    let pdf = document(&[""], &[]);
    for (index, edge) in [(1, 8), (usize::MAX, 8), (0, 0), (0, u32::MAX)] {
        assert!(render(pdf.clone(), index, edge).is_err());
    }
}

#[test]
fn annotations_stay_inert_and_file_backed_content_is_rejected() {
    let pdf = document(
        &[
            "/MediaBox [0 0 8 8] /Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 8 8]
             /A << /S /Launch /F (external) >> /AP << /N 5 0 R >> >>]",
            "/Contents 6 0 R",
        ],
        &[
            ("/Subtype /Form /BBox [0 0 8 8]", "0 0 8 8 re f"),
            ("/F (external)", "0 0 8 8 re f"),
        ],
    );
    let page = render(pdf.clone(), 0, 8).unwrap();
    assert_eq!(pixel(&page, 4, 4), [255; 4]);
    assert!(render(pdf, 1, 8).is_err());
}

#[test]
fn small_posters_still_reject_oversized_images_inside_forms() {
    let pdf = document(
        &["/Resources << /XObject << /Layer 5 0 R >> >> /Contents 4 0 R"],
        &[
            ("", "/Layer Do"),
            (
                "/Subtype /Form /BBox [0 0 1 1] /Resources << /XObject << /Photo 6 0 R >> >>",
                "/Photo Do",
            ),
            (
                "/Subtype /Image /Width 65536 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray",
                "x",
            ),
        ],
    );
    let error = render(pdf, 0, 8).unwrap_err();
    assert_eq!(
        error.to_string(),
        "This PDF page is too complex to preview here."
    );
}

fn size(page: &Page) -> (i32, i32) {
    let size = page.image.size(0);
    (size.width.0, size.height.0)
}

fn pixel(page: &Page, x: usize, y: usize) -> [u8; 4] {
    let offset = (y * size(page).0 as usize + x) * 4;
    page.image.as_bytes(0).unwrap()[offset..offset + 4]
        .try_into()
        .unwrap()
}

pub(in crate::preview::pdf) fn document(pages: &[&str], streams: &[(&str, &str)]) -> Arc<Vec<u8>> {
    let count = pages.len();
    let kids = (3..3 + count)
        .map(|id| format!("{id} 0 R "))
        .collect::<String>();
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        format!(
            "<< /Type /Pages /Kids [{kids}] /Count {count} /MediaBox [0 0 600 800] /Resources <<>> >>"
        ),
    ];
    objects.extend(
        pages
            .iter()
            .map(|page| format!("<< /Type /Page /Parent 2 0 R {page} >>")),
    );
    objects.extend(streams.iter().map(|(dict, data)| {
        format!(
            "<< /Length {} {dict} >>\nstream\n{data}\nendstream",
            data.len()
        )
    }));

    let mut pdf = String::from("%PDF-1.4\n");
    let size = objects.len() + 1;
    let mut offsets = Vec::new();
    for object in objects {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", offsets.len()).unwrap();
    }
    let start = pdf.len();
    writeln!(pdf, "xref\n0 {size}\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF"
    )
    .unwrap();
    Arc::new(pdf.into_bytes())
}
