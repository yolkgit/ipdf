//! `embed-pdfium` 기능을 켜면 PDFium 라이브러리를 실행 파일 안에 넣는다.
//!
//! 넣을 파일은 환경변수 `IPDF_EMBED_PDFIUM` 로 알려 준다.
//!
//! ```bash
//! IPDF_EMBED_PDFIUM=/경로/pdfium.dll cargo build --release --features embed-pdfium
//! ```
//!
//! 이러면 받는 사람은 **파일 하나만** 내려받아 쓰면 된다. DLL 을 따로 챙기지
//! 않아도 되고, 둘 중 하나만 복사해서 안 돌아가는 일도 없다.

use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-env-changed=IPDF_EMBED_PDFIUM");

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let dest = out_dir.join("pdfium.bin");

    let embedding = std::env::var("CARGO_FEATURE_EMBED_PDFIUM").is_ok();

    if !embedding {
        // 기능이 꺼져 있으면 빈 파일을 둔다 (include_bytes! 가 항상 컴파일되게)
        std::fs::write(&dest, []).expect("빈 자리 파일을 쓰지 못했다");
        return;
    }

    let src = match std::env::var("IPDF_EMBED_PDFIUM") {
        Ok(v) => PathBuf::from(v),
        Err(_) => panic!(
            "\n\n  embed-pdfium 기능을 켰지만 넣을 파일을 알려 주지 않았습니다.\n  \
             IPDF_EMBED_PDFIUM 에 pdfium.dll (또는 libpdfium.so) 경로를 넣어 주세요.\n  \
             예) IPDF_EMBED_PDFIUM=/경로/pdfium.dll cargo build --release --features embed-pdfium\n\n"
        ),
    };

    if !src.is_file() {
        panic!("\n\n  IPDF_EMBED_PDFIUM 이 가리키는 파일이 없습니다: {}\n\n", src.display());
    }

    println!("cargo:rerun-if-changed={}", src.display());
    std::fs::copy(&src, &dest)
        .unwrap_or_else(|e| panic!("\n\n  PDFium 을 넣지 못했습니다: {} — {e}\n\n", src.display()));

    let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    println!("cargo:warning=PDFium {} 바이트를 실행 파일에 넣었습니다", size);
}
