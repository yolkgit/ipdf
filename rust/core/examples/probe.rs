//! 창 없이 핵심만 확인한다 — PDFium 을 찾아 PDF 를 열고 한 쪽을 그려 본다.
//!
//! 실행 파일에 PDFium 을 넣은 빌드가 제대로 되었는지 확인할 때 쓴다.
//!
//! ```bash
//! cargo run --example probe --features embed-pdfium -- 시험.pdf
//! ```
fn main() {
    let path = match std::env::args().nth(1) {
        Some(p) => p,
        None => {
            eprintln!("쓰는 법: probe <파일.pdf>");
            std::process::exit(2);
        }
    };

    println!("실행 파일 하나로 도는 빌드인가: {}", ipdf_core::is_single_file_build());

    match ipdf_core::find_pdfium() {
        Ok(p) => println!("PDFium: {}", p.display()),
        Err(e) => {
            eprintln!("PDFium 을 찾지 못했습니다:\n{e}");
            std::process::exit(1);
        }
    }

    let doc = match ipdf_core::Document::open(&path, None) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("열지 못했습니다: {e}");
            std::process::exit(1);
        }
    };
    println!("쪽 수: {}", doc.page_count());

    let (w, h) = doc.page_size(0).expect("쪽 크기");
    println!("1쪽 크기: {w:.0} x {h:.0} pt");

    let r = ipdf_core::render::render(&doc, ipdf_core::render::RenderRequest::new(0, 1.0))
        .expect("렌더링");
    println!("1쪽 그림: {} x {} 픽셀, 흰 픽셀 비율 {:.3}", r.width, r.height, r.blank_ratio());

    println!("\n모두 정상입니다.");
}
