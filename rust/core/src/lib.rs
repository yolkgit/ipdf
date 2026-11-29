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
#[cfg(target_os = "windows")]
pub mod print_win;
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

    // 밖에서 못 찾았으면, 실행 파일 안에 넣어 둔 것을 꺼내 쓴다
    match embedded::extract() {
        Ok(Some(p)) => return Ok(p),
        Ok(None) => {}
        Err(e) => tried.push(format!("    (실행 파일에 넣어 둔 것을 꺼내지 못했습니다: {e})")),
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

/// 실행 파일 안에 넣어 둔 PDFium.
///
/// `embed-pdfium` 기능으로 빌드하면 라이브러리가 실행 파일 안에 들어간다.
/// 처음 실행할 때 한 번 꺼내 두고, 그다음부터는 꺼내 둔 것을 그대로 쓴다.
mod embedded {
    use std::path::PathBuf;

    const BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/pdfium.bin"));

    /// 꺼내 둘 곳. 쓰기 권한이 있고, 프로그램을 지워도 남아 있어도 괜찮은 자리.
    fn cache_dir() -> Option<PathBuf> {
        let base = if cfg!(target_os = "windows") {
            std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
        } else {
            std::env::var_os("XDG_CACHE_HOME")
                .map(PathBuf::from)
                .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        }?;
        Some(base.join("ipdf"))
    }

    fn file_name() -> String {
        // 크기를 이름에 넣어 둔다 — 프로그램을 새로 받으면 라이브러리도 새로 꺼내진다
        let ext = if cfg!(target_os = "windows") {
            "dll"
        } else if cfg!(target_os = "macos") {
            "dylib"
        } else {
            "so"
        };
        format!("pdfium-{}.{ext}", BYTES.len())
    }

    /// 넣어 둔 것이 있으면 꺼내서 그 경로를 돌려준다. 없으면 `None`.
    pub fn extract() -> std::io::Result<Option<PathBuf>> {
        if BYTES.is_empty() {
            return Ok(None); // 기능을 끄고 빌드한 경우
        }
        let Some(dir) = cache_dir() else {
            return Ok(None);
        };
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(file_name());

        // 이미 같은 크기로 꺼내져 있으면 그대로 쓴다 (시작이 빨라진다)
        if path.metadata().map(|m| m.len() as usize == BYTES.len()).unwrap_or(false) {
            return Ok(Some(path));
        }

        // 쓰다 말면 깨진 파일이 남으므로, 옆에 쓰고 바꿔 넣는다
        let tmp = dir.join(format!("{}.tmp{}", file_name(), std::process::id()));
        std::fs::write(&tmp, BYTES)?;
        match std::fs::rename(&tmp, &path) {
            Ok(()) => {}
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                // 다른 프로그램이 같은 파일을 쓰고 있어 바꿔 넣지 못할 수 있다.
                // 그때도 이미 온전한 파일이 있으면 그것을 쓴다.
                if path.metadata().map(|m| m.len() as usize == BYTES.len()).unwrap_or(false) {
                    return Ok(Some(path));
                }
                return Err(e);
            }
        }
        Ok(Some(path))
    }

    /// 실행 파일 안에 라이브러리가 들어 있는지.
    pub fn is_bundled() -> bool {
        !BYTES.is_empty()
    }
}

/// 실행 파일 하나로 돌아가는 빌드인지 (PDFium 을 안에 넣었는지).
pub fn is_single_file_build() -> bool {
    embedded::is_bundled()
}
