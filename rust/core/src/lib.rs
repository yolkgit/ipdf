//! iPDF 코어 — PDF 열기·렌더링·페이지 조작·저장.
//!
//! GUI 를 모른다. 그래서 화면 없이 테스트할 수 있다.
//!
//! PDFium 은 **런타임에** 바인딩한다. 실행 파일 옆에 둔 `pdfium.dll`(Windows) /
//! `libpdfium.so`(Linux) 를 찾아 쓰므로, 라이브러리를 바꿔 끼울 수 있고
//! 빌드에 C++ 툴체인이 필요하지 않다.

pub mod annot;
pub mod doc;
// 통합 테스트가 doc::Document 로 쓰므로 모듈도 공개한다
pub mod pages;
pub mod print;
pub mod render;

pub use annot::{Annot, Color, FontSource, Rect};
pub use doc::Document;
pub use pages::PageOrder;
pub use render::{RenderRequest, Rendered};

use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("PDFium 라이브러리를 찾지 못했습니다.\n  찾아본 곳:\n{0}\n\
             실행 파일과 같은 폴더에 pdfium.dll(Windows) 또는 libpdfium.so(Linux)를 두거나,\n\
             환경변수 IPDF_PDFIUM_PATH 로 경로를 지정해 주세요.")]
    PdfiumNotFound(String),

    #[error("PDFium 라이브러리를 열지 못했습니다: {0}\n  \
             32/64비트가 맞는지, 파일이 손상되지 않았는지 확인해 주세요.")]
    PdfiumLoad(String),

    #[error("PDF 를 열지 못했습니다: {0}")]
    Open(String),

    #[error("암호가 걸린 PDF 입니다. 암호를 입력해 주세요.")]
    PasswordRequired,

    #[error("암호가 맞지 않습니다.")]
    WrongPassword,

    #[error("저장하지 못했습니다: {0}")]
    Save(String),

    #[error("{0}쪽은 없습니다. (전체 {1}쪽)")]
    NoSuchPage(usize, usize),

    #[error("페이지를 렌더링하지 못했습니다: {0}")]
    Render(String),

    #[error("파일을 읽고 쓰지 못했습니다: {0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

/// PDFium 라이브러리를 찾는다.
///
/// 순서대로 본다:
///   1. `IPDF_PDFIUM_PATH` 환경변수 (파일 또는 폴더)
///   2. 실행 파일과 같은 폴더
///   3. 실행 파일 옆 `lib/` 폴더
///   4. 현재 작업 폴더
///
/// 운영체제의 기본 검색 경로는 일부러 쓰지 않는다. 엉뚱한 버전이 잡히면
/// 심볼이 맞지 않아 알기 어려운 오류가 나기 때문이다.
pub fn find_pdfium() -> Result<PathBuf> {
    let name = library_file_name();
    let mut tried = Vec::new();

    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(v) = std::env::var("IPDF_PDFIUM_PATH") {
        let p = PathBuf::from(&v);
        if p.is_dir() {
            candidates.push(p.join(name));
        } else {
            candidates.push(p);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(name));
            candidates.push(dir.join("lib").join(name));
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join(name));
        candidates.push(cwd.join("lib").join(name));
    }

    for c in candidates {
        if c.is_file() {
            return Ok(c);
        }
        tried.push(format!("    {}", c.display()));
    }

    Err(Error::PdfiumNotFound(tried.join("\n")))
}

fn library_file_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "pdfium.dll"
    } else if cfg!(target_os = "macos") {
        "libpdfium.dylib"
    } else {
        "libpdfium.so"
    }
}

/// 저장할 때 원본을 먼저 지우지 않도록, 같은 폴더에 임시 파일로 쓴 뒤 바꿔 넣는다.
///
/// 중간에 실패해도 원본이 남는다. 현장에서 쓰는 파일이라 이 쪽이 중요하다.
pub(crate) fn replace_file_atomically(target: &Path, write: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
    let dir = target.parent().unwrap_or_else(|| Path::new("."));
    let stem = target.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = dir.join(format!(".{stem}.ipdf-tmp"));

    // 이전에 실패해 남은 임시 파일이 있으면 치운다
    let _ = std::fs::remove_file(&tmp);

    write(&tmp)?;

    // 같은 볼륨 안에서의 rename 이라 덮어쓰기가 원자적이다.
    match std::fs::rename(&tmp, target) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(Error::Save(format!("{} 로 바꿔 넣지 못했습니다: {e}", target.display())))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 라이브러리_이름은_운영체제에_맞는다() {
        let n = library_file_name();
        if cfg!(target_os = "windows") {
            assert_eq!(n, "pdfium.dll");
        } else if cfg!(target_os = "macos") {
            assert_eq!(n, "libpdfium.dylib");
        } else {
            assert_eq!(n, "libpdfium.so");
        }
    }

    #[test]
    fn 못_찾으면_찾아본_곳을_알려준다() {
        // 환경변수를 엉뚱한 곳으로 두고 찾게 한다
        temp_env_var("IPDF_PDFIUM_PATH", "/없는/폴더", || {
            let e = find_pdfium().unwrap_err();
            let msg = e.to_string();
            assert!(msg.contains("찾아본 곳"), "안내가 없다: {msg}");
            assert!(msg.contains("IPDF_PDFIUM_PATH"), "환경변수 안내가 없다: {msg}");
        });
    }

    #[test]
    fn 임시파일로_쓴_뒤_바꿔_넣는다() {
        let dir = std::env::temp_dir().join(format!("ipdf-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("문서.pdf");
        std::fs::write(&target, b"old").unwrap();

        replace_file_atomically(&target, |tmp| {
            std::fs::write(tmp, b"new")?;
            Ok(())
        })
        .unwrap();

        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        // 임시 파일이 남지 않는다
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("ipdf-tmp"))
            .collect();
        assert!(leftovers.is_empty(), "임시 파일이 남았다");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 쓰기가_실패하면_원본이_남는다() {
        let dir = std::env::temp_dir().join(format!("ipdf-test-fail-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("문서.pdf");
        std::fs::write(&target, b"original").unwrap();

        let r = replace_file_atomically(&target, |_tmp| {
            Err(Error::Save("일부러 실패".into()))
        });

        assert!(r.is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"original", "원본이 바뀌었다");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 환경변수를 잠깐 바꿔 실행한다. 테스트를 순서대로 돌리기 위해 잠금을 쓴다.
    fn temp_env_var(key: &str, val: &str, f: impl FnOnce()) {
        use std::sync::Mutex;
        static LOCK: Mutex<()> = Mutex::new(());
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let old = std::env::var(key).ok();
        std::env::set_var(key, val);
        f();
        match old {
            Some(v) => std::env::set_var(key, v),
            None => std::env::remove_var(key),
        }
    }
}
