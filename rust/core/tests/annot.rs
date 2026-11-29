//! 주석을 PDF 에 구워 넣은 뒤 **실제로 그려졌는지** 픽셀로 확인한다.
//!
//! `pdfium.rs` 와 같은 이유로 테스트 함수 하나에 모았다(PDFium 은 프로세스마다
//! 한 번만 초기화해야 한다). 통합 테스트는 파일별로 다른 프로세스에서 돌기 때문에
//! 이 파일과 `pdfium.rs` 는 서로 영향을 주지 않는다.

use ipdf_core::annot::{self, Annot, Color, FontSource, Rect};
use ipdf_core::{render, Document};
use std::path::PathBuf;

fn test_pdf() -> Option<PathBuf> {
    std::env::var("IPDF_TEST_PDF").ok().map(PathBuf::from).filter(|p| p.is_file())
}

/// 어떤 색이 화면에 얼마나 있는지 센다. (±tol 범위)
fn count_near(r: &render::Rendered, want: (u8, u8, u8), tol: i32) -> usize {
    r.rgba
        .chunks_exact(4)
        .filter(|px| {
            (px[0] as i32 - want.0 as i32).abs() <= tol
                && (px[1] as i32 - want.1 as i32).abs() <= tol
                && (px[2] as i32 - want.2 as i32).abs() <= tol
        })
        .count()
}

#[test]
fn 주석이_pdf_에_실제로_그려진다() {
    if ipdf_core::find_pdfium().is_err() {
        eprintln!("건너뜀: PDFium 을 찾지 못했다.");
        return;
    }
    let Some(sample) = test_pdf() else {
        eprintln!("건너뜀: IPDF_TEST_PDF 가 없다.");
        return;
    };

    let dir = std::env::temp_dir().join(format!("ipdf-annot-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    // ── 넣기 전 상태를 재 둔다 ────────────────────────────────
    let doc = Document::open(&sample, None).unwrap();
    let before = render::render(&doc, render::RenderRequest::new(0, 1.0)).unwrap();
    let red_before = count_near(&before, (220, 40, 40), 30);
    let blue_before = count_near(&before, (40, 90, 220), 30);
    drop(doc);
    eprintln!("  넣기 전 — 붉은 픽셀 {red_before}, 푸른 픽셀 {blue_before}");

    // ── 네모·형광펜·펜 자국을 넣는다 (글꼴이 없어도 되는 것들) ──
    let mut doc = Document::open(&sample, None).unwrap();
    let annots = vec![
        Annot::Rect {
            page: 0,
            rect: Rect::new(60.0, 500.0, 200.0, 80.0),
            stroke: Some(Color::RED),
            stroke_width: 3.0,
            fill: None,
        },
        Annot::Highlight {
            page: 0,
            rect: Rect::new(60.0, 620.0, 240.0, 24.0),
            color: Color::HIGHLIGHT,
        },
        Annot::Ink {
            page: 0,
            points: vec![(80.0, 700.0), (160.0, 740.0), (240.0, 700.0), (320.0, 745.0)],
            width: 4.0,
            color: Color::BLUE,
        },
    ];

    let n = annot::flatten(&mut doc, &annots, &FontSource::Builtin).expect("넣기 실패");
    assert_eq!(n, 3, "넣은 개수가 다르다");
    assert!(doc.is_dirty(), "고친 표시가 안 붙었다");

    // ── 그려졌는지 픽셀로 확인 ────────────────────────────────
    let after = render::render(&doc, render::RenderRequest::new(0, 1.0)).unwrap();
    let red_after = count_near(&after, (220, 40, 40), 30);
    let blue_after = count_near(&after, (40, 90, 220), 30);
    eprintln!("  넣은 뒤 — 붉은 픽셀 {red_after}, 푸른 픽셀 {blue_after}");

    assert!(red_after > red_before + 200, "붉은 네모가 안 보인다 ({red_before} → {red_after})");
    assert!(blue_after > blue_before + 100, "푸른 펜 자국이 안 보인다 ({blue_before} → {blue_after})");

    // 형광펜은 반투명이라 노랗게 깔린다
    let yellowish = after
        .rgba
        .chunks_exact(4)
        .filter(|px| px[0] > 200 && px[1] > 190 && px[2] < 170)
        .count();
    assert!(yellowish > 500, "형광펜 자리가 노랗지 않다 ({yellowish})");
    eprintln!("  네모·형광펜·펜 자국 OK");

    // ── 저장하고 다시 열어도 남아 있는지 ──────────────────────
    let saved = dir.join("주석.pdf");
    doc.save_as(&saved).expect("저장 실패");
    let reopened = Document::open(&saved, None).expect("저장한 파일이 안 열린다");
    let again = render::render(&reopened, render::RenderRequest::new(0, 1.0)).unwrap();
    let red_again = count_near(&again, (220, 40, 40), 30);
    assert!(
        red_again > red_before + 200,
        "저장했더니 주석이 사라졌다 ({red_before} → {red_again})"
    );
    eprintln!("  저장 후에도 남아 있음 OK");

    // ── 도장(그림)이 PDF 에 들어가는지 ────────────────────────
    {
        // 가운데가 뚫린 붉은 네모 도장을 만든다
        let mut stamp = image::RgbaImage::new(120, 120);
        for (x, y, px) in stamp.enumerate_pixels_mut() {
            let edge = x < 14 || x >= 106 || y < 14 || y >= 106;
            *px = if edge {
                image::Rgba([210, 30, 30, 255])
            } else {
                image::Rgba([0, 0, 0, 0]) // 속은 비운다
            };
        }
        let stamp = image::DynamicImage::ImageRgba8(stamp);

        let mut doc_s = Document::open(&sample, None).unwrap();
        let plain = render::render(&doc_s, render::RenderRequest::new(0, 1.0)).unwrap();
        let red_before = count_near(&plain, (210, 30, 30), 35);

        let n = annot::flatten(
            &mut doc_s,
            &[Annot::Stamp {
                page: 0,
                rect: Rect::new(200.0, 300.0, 120.0, 120.0),
                rotation_deg: 0.0,
                image: stamp.clone(),
            }],
            &FontSource::Builtin,
        )
        .expect("도장을 넣지 못했다");
        assert_eq!(n, 1);

        let after = render::render(&doc_s, render::RenderRequest::new(0, 1.0)).unwrap();
        let red_after = count_near(&after, (210, 30, 30), 35);
        assert!(
            red_after > red_before + 300,
            "도장이 그려지지 않았다 ({red_before} → {red_after})"
        );

        // 저장했다 다시 열어도 남아 있어야 한다
        let stamped = dir.join("도장.pdf");
        doc_s.save_as(&stamped).expect("도장 저장 실패");
        let re = Document::open(&stamped, None).expect("저장한 파일이 안 열린다");
        let again = render::render(&re, render::RenderRequest::new(0, 1.0)).unwrap();
        assert!(
            count_near(&again, (210, 30, 30), 35) > red_before + 300,
            "저장했더니 도장이 사라졌다"
        );
        render::render(&re, render::RenderRequest::new(0, 2.0))
            .unwrap()
            .save_png(dir.join("도장확인.png"))
            .ok();
        eprintln!("  도장 OK — 붉은 픽셀 {red_before} → {red_after}");

        // 기울여 찍어도 들어간다
        let mut doc_r = Document::open(&sample, None).unwrap();
        annot::flatten(
            &mut doc_r,
            &[Annot::Stamp {
                page: 0,
                rect: Rect::new(200.0, 300.0, 120.0, 120.0),
                rotation_deg: 20.0,
                image: stamp,
            }],
            &FontSource::Builtin,
        )
        .expect("기울인 도장을 넣지 못했다");
        let tilted = render::render(&doc_r, render::RenderRequest::new(0, 1.0)).unwrap();
        assert!(
            count_near(&tilted, (210, 30, 30), 35) > red_before + 300,
            "기울인 도장이 안 보인다"
        );
        eprintln!("  기울인 도장 OK");
    }

    // ── 한글 글상자는 글꼴이 없으면 미리 막는다 ───────────────
    let mut doc2 = Document::open(&sample, None).unwrap();
    let korean = vec![Annot::Text {
        page: 0,
        x: 70.0,
        y: 300.0,
        size: 18.0,
        color: Color::BLACK,
        content: "제설제 25kg 포장 확인".into(),
    }];
    let e = annot::flatten(&mut doc2, &korean, &FontSource::Builtin).unwrap_err();
    assert!(e.to_string().contains("글꼴이 필요"), "안내가 다르다: {e}");
    eprintln!("  한글 글꼴 없이 넣으려 하면 막음 OK");

    // ── 글꼴이 있으면 한글이 실제로 들어간다 ──────────────────
    match annot::find_system_korean_font() {
        Some(font) => {
            let mut doc3 = Document::open(&sample, None).unwrap();
            let plain = render::render(&doc3, render::RenderRequest::new(0, 1.0)).unwrap();
            let dark_before = plain
                .rgba
                .chunks_exact(4)
                .filter(|px| px[0] < 100 && px[1] < 100 && px[2] < 100)
                .count();

            let n = annot::flatten(&mut doc3, &korean, &FontSource::TrueType(font.clone()))
                .unwrap_or_else(|e| panic!("한글 글상자를 넣지 못했다 ({}): {e}", font.display()));
            assert_eq!(n, 1);

            let with_text = render::render(&doc3, render::RenderRequest::new(0, 1.0)).unwrap();
            let dark_after = with_text
                .rgba
                .chunks_exact(4)
                .filter(|px| px[0] < 100 && px[1] < 100 && px[2] < 100)
                .count();
            assert!(
                dark_after > dark_before + 100,
                "한글 글자가 그려지지 않았다 ({dark_before} → {dark_after})"
            );
            render::render(&doc3, render::RenderRequest::new(0, 2.0))
                .unwrap()
                .save_png(dir.join("한글글상자.png"))
                .ok();
            eprintln!("  한글 글상자 OK — 어두운 픽셀 {dark_before} → {dark_after}");
        }
        None => eprintln!("  (한글 글꼴이 없어 글상자 확인은 건너뜀)"),
    }

    // ── 영문은 내장 글꼴로도 들어간다 ─────────────────────────
    let mut doc4 = Document::open(&sample, None).unwrap();
    let ascii = vec![Annot::Text {
        page: 0,
        x: 70.0,
        y: 350.0,
        size: 20.0,
        color: Color::RED,
        content: "CHECKED 2026".into(),
    }];
    assert_eq!(annot::flatten(&mut doc4, &ascii, &FontSource::Builtin).unwrap(), 1);
    let r = render::render(&doc4, render::RenderRequest::new(0, 1.0)).unwrap();
    assert!(
        count_near(&r, (220, 40, 40), 40) > red_before + 50,
        "영문 글상자가 안 보인다"
    );
    eprintln!("  영문 글상자 OK");

    // ── 없는 쪽에 붙은 표시는 조용히 건너뛴다 ─────────────────
    let mut doc5 = Document::open(&sample, None).unwrap();
    let ghost = vec![Annot::Highlight {
        page: 9999,
        rect: Rect::new(0.0, 0.0, 10.0, 10.0),
        color: Color::HIGHLIGHT,
    }];
    assert_eq!(annot::flatten(&mut doc5, &ghost, &FontSource::Builtin).unwrap(), 0);
    assert!(!doc5.is_dirty(), "아무것도 안 넣었는데 고친 표시가 붙었다");

    // 빈 목록도 괜찮다
    assert_eq!(annot::flatten(&mut doc5, &[], &FontSource::Builtin).unwrap(), 0);
    eprintln!("  없는 쪽·빈 목록 OK");

    if std::env::var("IPDF_KEEP_OUTPUT").is_ok() {
        eprintln!("  결과물을 남겼다: {}", dir.display());
    } else {
        std::fs::remove_dir_all(&dir).ok();
    }
    eprintln!("\n  주석 전체 통과 ✔");
}
