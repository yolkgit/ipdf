//! 실제 PDF 로 돌리는 통합 테스트.
//!
//! **일부러 테스트 함수 하나에 모아 두었다.** PDFium 은 프로세스마다 한 번만
//! 초기화해야 하는데 `cargo test` 는 테스트를 여러 스레드에서 병렬로 돌린다.
//! 테스트를 나누면 스레드마다 PDFium 을 따로 열어 멈춰 버린다.
//! 그래서 한 함수 안에서 차례대로 확인하고, 어디서 틀렸는지는 메시지로 알린다.
//!
//! 돌리는 방법:
//! ```bash
//! IPDF_PDFIUM_PATH=/경로/libpdfium.so IPDF_TEST_PDF=/경로/시험.pdf cargo test
//! ```
//! 둘 중 하나라도 없으면 건너뛴다(통과로 처리). 어떤 것이 없어 건너뛰었는지 찍는다.

use ipdf_core::{doc::Document, pages, render, Error};
use std::path::PathBuf;

fn test_pdf() -> Option<PathBuf> {
    std::env::var("IPDF_TEST_PDF").ok().map(PathBuf::from).filter(|p| p.is_file())
}

fn tmp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("ipdf-it-{tag}-{}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn 실제_pdf_로_전체_흐름을_확인한다() {
    if ipdf_core::find_pdfium().is_err() {
        eprintln!("건너뜀: PDFium 을 찾지 못했다. IPDF_PDFIUM_PATH 를 지정할 것.");
        return;
    }
    let Some(sample) = test_pdf() else {
        eprintln!("건너뜀: IPDF_TEST_PDF 가 없다.");
        return;
    };

    // ── 열기 ──────────────────────────────────────────────────
    let doc = Document::open(&sample, None).expect("시험용 PDF 를 열지 못했다");
    let total = doc.page_count();
    assert!(total > 0, "쪽이 없다");
    assert!(!doc.is_dirty(), "막 열었는데 고친 표시가 붙어 있다");
    assert_eq!(doc.path(), Some(sample.as_path()));
    eprintln!("  열기 OK — {total}쪽");

    let (pw, ph) = doc.page_size(0).expect("쪽 크기를 읽지 못했다");
    assert!(pw > 1.0 && ph > 1.0, "쪽 크기가 이상하다: {pw}×{ph}");

    // 없는 쪽을 달라고 하면 쪽수를 알려 준다
    match doc.page_size(total + 5) {
        Err(Error::NoSuchPage(asked, got)) => {
            assert_eq!(asked, total + 6, "사람이 읽는 번호(1부터)가 아니다");
            assert_eq!(got, total);
        }
        other => panic!("없는 쪽인데 막지 않았다: {other:?}"),
    }

    // 없는 파일
    assert!(
        matches!(Document::open("/없는/파일.pdf", None), Err(Error::Open(_))),
        "없는 파일이 열렸다"
    );
    eprintln!("  오류 처리 OK");

    // ── 렌더링 ────────────────────────────────────────────────
    let r1 = render::render(&doc, render::RenderRequest::new(0, 1.0)).expect("렌더링 실패");
    assert!((r1.width as f32 - pw).abs() <= 2.0, "너비 {} vs {pw}", r1.width);
    assert!((r1.height as f32 - ph).abs() <= 2.0, "높이 {} vs {ph}", r1.height);
    assert_eq!(r1.rgba.len(), (r1.width * r1.height * 4) as usize, "픽셀 수가 안 맞다");

    // 글자가 있으면 온통 흰색도, 온통 검정도 아니다
    let blank = r1.blank_ratio();
    assert!(blank < 0.999, "아무것도 그려지지 않았다 (흰 픽셀 {blank:.4})");
    assert!(blank > 0.30, "온통 어둡다 — 렌더링이 잘못됐다 (흰 픽셀 {blank:.4})");
    eprintln!("  렌더링 OK — {}×{} (흰 픽셀 {blank:.3})", r1.width, r1.height);

    // 배율
    let r2 = render::render(&doc, render::RenderRequest::new(0, 2.0)).expect("2배 렌더링 실패");
    assert!(
        (r2.width as i64 - r1.width as i64 * 2).abs() <= 2,
        "2배인데 {} → {}", r1.width, r2.width
    );

    // 터무니없는 배율도 버틴다
    let tiny = render::render(&doc, render::RenderRequest::new(0, 0.0)).expect("0배 렌더링 실패");
    assert!(tiny.width >= 1 && tiny.height >= 1);
    let huge = render::render(&doc, render::RenderRequest::new(0, 1000.0)).expect("1000배 렌더링 실패");
    assert!(huge.width <= 10_000 && huge.height <= 10_000, "상한이 없다: {}×{}", huge.width, huge.height);
    eprintln!("  배율 한계 OK");

    // 90도 회전은 가로세로를 바꾼다
    let turned = render::render(
        &doc,
        render::RenderRequest::new(0, 1.0).rotated(render::ViewRotation::Cw90),
    )
    .expect("회전 렌더링 실패");
    assert!(
        (turned.width as i64 - r1.height as i64).abs() <= 2,
        "{}×{} 가 {}×{} 로 돌지 않았다", r1.width, r1.height, turned.width, turned.height
    );

    // 썸네일은 긴 쪽이 정해진 크기
    let th = render::render_thumbnail(&doc, 0, 160).expect("썸네일 실패");
    assert!(th.width.max(th.height) <= 162 && th.width.max(th.height) >= 150, "{}×{}", th.width, th.height);
    eprintln!("  회전·썸네일 OK");

    // PNG 로 저장되는지
    let dir = tmp_dir("png");
    let png = dir.join("쪽1.png");
    th.save_png(&png).expect("PNG 저장 실패");
    assert!(png.metadata().map(|m| m.len() > 100).unwrap_or(false), "PNG 가 비었다");
    std::fs::remove_dir_all(&dir).ok();

    // ── 저장 ──────────────────────────────────────────────────
    let dir = tmp_dir("save");
    let copy = dir.join("사본.pdf");
    let mut doc2 = Document::open(&sample, None).unwrap();
    doc2.save_as(&copy).expect("다른 이름으로 저장 실패");
    assert_eq!(doc2.path(), Some(copy.as_path()), "기준 경로가 안 바뀌었다");
    assert!(!doc2.is_dirty());
    assert_eq!(
        Document::open(&copy, None).unwrap().page_count(),
        total,
        "저장한 파일의 쪽수가 다르다"
    );
    eprintln!("  저장 OK");

    // ── 쪽 돌리기 ─────────────────────────────────────────────
    let upright = doc2.page_size(0).unwrap();
    pages::rotate(&mut doc2, 0, true).expect("회전 실패");
    assert!(doc2.is_dirty(), "고친 표시가 안 붙었다");

    // 90도 돌리면 가로세로가 바뀐다 (쪽 자체가 돌아갔다는 뜻)
    let turned_size = doc2.page_size(0).unwrap();
    assert_eq!(
        (turned_size.0, turned_size.1), (upright.1, upright.0),
        "90도 돌렸는데 쪽 크기가 바뀌지 않았다"
    );

    // 여기서 네 번 더 돌리면 제자리로 온다
    for _ in 0..4 {
        pages::rotate(&mut doc2, 0, true).unwrap();
    }
    assert_eq!(turned_size, doc2.page_size(0).unwrap(), "네 번 돌렸는데 크기가 달라졌다");

    // 반대로 한 번 돌리면 처음 모양으로 돌아온다
    pages::rotate(&mut doc2, 0, false).unwrap();
    assert_eq!(upright, doc2.page_size(0).unwrap(), "반대로 돌렸는데 처음으로 안 왔다");
    assert!(
        matches!(pages::rotate(&mut doc2, total + 1, true), Err(Error::NoSuchPage(..))),
        "없는 쪽이 돌아갔다"
    );
    eprintln!("  쪽 돌리기 OK");

    // ── 복제 ──────────────────────────────────────────────────
    let dup_before = doc2.page_count();
    pages::duplicate(&mut doc2, 0).expect("복제 실패");
    assert_eq!(doc2.page_count(), dup_before + 1, "복제했는데 쪽수가 안 늘었다");
    eprintln!("  복제 OK — {dup_before} → {}쪽", doc2.page_count());

    // ── 지우기 ────────────────────────────────────────────────
    let del_before = doc2.page_count();
    assert_eq!(pages::delete(&mut doc2, &[999]).unwrap(), 0, "없는 쪽을 지웠다고 한다");
    assert_eq!(doc2.page_count(), del_before);

    assert_eq!(pages::delete(&mut doc2, &[0]).unwrap(), 1);
    assert_eq!(doc2.page_count(), del_before - 1, "지웠는데 쪽수가 안 줄었다");

    // 모두 지우려 하면 막는다
    let all: Vec<usize> = (0..doc2.page_count()).collect();
    let e = pages::delete(&mut doc2, &all).unwrap_err();
    assert!(e.to_string().contains("한 쪽은 남아야"), "안내가 다르다: {e}");
    assert_eq!(doc2.page_count(), all.len(), "막았는데 쪽이 지워졌다");
    eprintln!("  지우기 OK");

    // ── 빼내기 ────────────────────────────────────────────────
    let out = dir.join("빼낸쪽.pdf");
    assert_eq!(pages::extract_to_file(&doc2, &[0], &out).expect("빼내기 실패"), 1);
    assert_eq!(Document::open(&out, None).unwrap().page_count(), 1);

    let nothing = dir.join("없어야한다.pdf");
    assert!(pages::extract_to_file(&doc2, &[], &nothing).is_err(), "빈 선택을 허용했다");
    assert!(!nothing.exists(), "빈 파일이 만들어졌다");
    eprintln!("  빼내기 OK");

    // ── 붙이기 ────────────────────────────────────────────────
    let mut doc3 = Document::open(&sample, None).unwrap();
    let added = pages::append_file(&mut doc3, &sample, None).expect("붙이기 실패");
    assert_eq!(added, total);
    assert_eq!(doc3.page_count(), total * 2, "붙였는데 쪽수가 안 맞다");
    eprintln!("  붙이기 OK — {}쪽", doc3.page_count());

    // ── 쪽 순서 바꾸기 ────────────────────────────────────────
    // 쪽마다 다른 그림이 있어야 순서가 바뀐 것을 알 수 있다.
    // 1쪽에만 큰 붉은 네모를 넣고, 순서를 뒤집어 확인한다.
    {
        use ipdf_core::annot::{self, Annot, Color, FontSource, Rect};
        let mut marked = Document::open(&sample, None).unwrap();
        if marked.page_count() >= 2 {
            annot::flatten(
                &mut marked,
                &[Annot::Rect {
                    page: 0,
                    rect: Rect::new(50.0, 50.0, 300.0, 200.0),
                    stroke: None,
                    stroke_width: 0.0,
                    fill: Some(Color::RED),
                }],
                &FontSource::Builtin,
            )
            .unwrap();

            let red_of = |d: &Document, page: usize| -> usize {
                render::render(d, render::RenderRequest::new(page, 0.5))
                    .unwrap()
                    .rgba
                    .chunks_exact(4)
                    .filter(|px| px[0] > 180 && px[1] < 90 && px[2] < 90)
                    .count()
            };

            let n = marked.page_count();
            let red_first = red_of(&marked, 0);
            let red_last = red_of(&marked, n - 1);
            assert!(red_first > 500, "표시를 넣은 1쪽이 붉지 않다 ({red_first})");
            assert!(red_last < red_first / 4, "엉뚱한 쪽까지 붉다 ({red_last})");

            // 뒤집는다
            let reversed: Vec<usize> = (0..n).rev().collect();
            pages::reorder(&mut marked, &reversed).expect("순서 바꾸기 실패");
            assert_eq!(marked.page_count(), n, "쪽수가 변했다");

            let after_first = red_of(&marked, 0);
            let after_last = red_of(&marked, n - 1);
            assert!(after_last > 500, "붉은 쪽이 마지막으로 가지 않았다 ({after_last})");
            assert!(after_first < after_last / 4, "첫 쪽이 아직 붉다 ({after_first})");
            eprintln!("  쪽 순서 바꾸기 OK — 붉은 쪽이 1쪽 → {}쪽으로 이동", n);

            // 잘못된 순서는 막는다
            assert!(pages::reorder(&mut marked, &[0]).is_err(), "개수가 모자란데 받아들였다");
            assert!(pages::reorder(&mut marked, &vec![0; n]).is_err(), "같은 쪽이 겹치는데 받아들였다");
            let mut bad: Vec<usize> = (0..n).collect();
            bad[0] = 999;
            assert!(pages::reorder(&mut marked, &bad).is_err(), "없는 쪽을 받아들였다");
            eprintln!("  잘못된 순서 막기 OK");
        }
    }

    // ── 인쇄용 사본 만들기 ────────────────────────────────────
    {
        use ipdf_core::annot::{Annot, Color, FontSource, Rect};
        use ipdf_core::print;
        let d = Document::open(&sample, None).unwrap();
        let out = print::prepare(
            &d,
            &[Annot::Highlight {
                page: 0,
                rect: Rect::new(40.0, 40.0, 200.0, 30.0),
                color: Color::HIGHLIGHT,
            }],
            &FontSource::Builtin,
        )
        .expect("인쇄용 사본 실패");
        assert!(out.is_file(), "사본이 만들어지지 않았다");
        let printed = Document::open(&out, None).expect("사본이 열리지 않는다");
        assert_eq!(printed.page_count(), total, "사본의 쪽수가 다르다");
        // 원본은 그대로여야 한다
        assert!(!d.is_dirty(), "인쇄 사본을 만들면서 원본을 고쳤다");
        std::fs::remove_file(&out).ok();
        eprintln!("  인쇄용 사본 OK");
    }

    // ── 고친 내용이 저장되고 다시 열린다 ──────────────────────
    let final_path = dir.join("최종.pdf");
    doc3.save_as(&final_path).expect("최종 저장 실패");
    let reopened = Document::open(&final_path, None).expect("저장한 파일이 열리지 않는다");
    assert_eq!(reopened.page_count(), total * 2);
    // 저장한 파일도 렌더링된다
    let rr = render::render(&reopened, render::RenderRequest::new(0, 1.0)).expect("재렌더링 실패");
    assert!(rr.blank_ratio() < 0.999, "저장한 파일이 빈 화면이다");
    eprintln!("  저장 후 재확인 OK");

    std::fs::remove_dir_all(&dir).ok();
    eprintln!("\n  전체 흐름 통과 ✔");
}
