//! 문서 열기·저장.

use crate::{replace_file_atomically, Error, Result};
use pdfium_render::prelude::*;
use std::cell::OnceCell;
use std::path::{Path, PathBuf};

thread_local! {
    /// PDFium 은 스레드 안전하지 않으므로 스레드마다 하나씩 둔다.
    /// 프로그램이 끝날 때까지 쓰는 것이라 일부러 흘려 둔다(`Box::leak`) — 문서가
    /// 이 바인딩을 참조해야 하는데, 그래야 수명이 서로 얽히지 않는다.
    static PDFIUM: OnceCell<&'static Pdfium> = const { OnceCell::new() };
}

fn pdfium() -> Result<&'static Pdfium> {
    PDFIUM.with(|cell| {
        if let Some(p) = cell.get() {
            return Ok(*p);
        }
        let path = crate::find_pdfium()?;
        let bindings = Pdfium::bind_to_library(&path)
            .map_err(|e| Error::PdfiumLoad(format!("{} — {e}", path.display())))?;
        let leaked: &'static Pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
        let _ = cell.set(leaked);
        Ok(leaked)
    })
}

/// 이 스레드의 PDFium 을 빌려 준다. 윈도우 직접 인쇄처럼 바인딩이 직접 필요할 때 쓴다.
pub(crate) fn with_pdfium<T>(f: impl FnOnce(&'static Pdfium) -> Result<T>) -> Result<T> {
    let p = pdfium()?;
    f(p)
}

/// 열려 있는 PDF 한 개.
pub struct Document {
    inner: PdfDocument<'static>,
    path: Option<PathBuf>,
    dirty: bool,
}

// PdfDocument 는 Debug 를 구현하지 않으므로 필요한 것만 직접 보여 준다.
impl std::fmt::Debug for Document {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Document")
            .field("path", &self.path)
            .field("pages", &self.page_count())
            .field("dirty", &self.dirty)
            .finish()
    }
}

impl Document {
    /// 파일에서 연다. 암호가 걸려 있으면 `password` 를 넣는다.
    pub fn open(path: impl AsRef<Path>, password: Option<&str>) -> Result<Self> {
        let path = path.as_ref();
        let p = pdfium()?;
        let pw = persist_password(password);
        let inner = p.load_pdf_from_file(path, pw).map_err(|e| map_open_error(e, password))?;
        Ok(Self { inner, path: Some(path.to_path_buf()), dirty: false })
    }

    /// 메모리에 있는 바이트에서 연다. (붙여넣기·끌어놓기 등)
    pub fn from_bytes(bytes: Vec<u8>, password: Option<&str>) -> Result<Self> {
        let p = pdfium()?;
        // PDFium 이 바이트를 계속 참조하므로 수명을 프로그램 끝까지 늘린다
        let leaked: &'static [u8] = Vec::leak(bytes);
        let inner = p
            .load_pdf_from_byte_slice(leaked, persist_password(password))
            .map_err(|e| map_open_error(e, password))?;
        Ok(Self { inner, path: None, dirty: false })
    }

    /// 빈 문서를 만든다.
    pub fn new_empty() -> Result<Self> {
        let p = pdfium()?;
        let inner = p.create_new_pdf().map_err(|e| Error::Open(e.to_string()))?;
        Ok(Self { inner, path: None, dirty: true })
    }

    pub fn page_count(&self) -> usize {
        self.inner.pages().len() as usize
    }

    /// 쪽 크기 (포인트 단위, 1pt = 1/72인치). A4 는 약 595×842.
    pub fn page_size(&self, index: usize) -> Result<(f32, f32)> {
        let page = self.page(index)?;
        Ok((page.width().value, page.height().value))
    }

    /// 지금 저장된 파일 경로. 바이트에서 열었으면 없다.
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// 고친 내용이 저장되지 않았는지.
    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    /// 기준 경로를 바꾼다. 쪽 순서를 바꿀 때처럼 문서를 통째로 갈아 끼울 때 쓴다.
    pub(crate) fn set_path(&mut self, path: PathBuf) {
        self.path = Some(path);
    }

    pub(crate) fn mark_dirty(&mut self) {
        self.dirty = true;
    }

    pub(crate) fn inner(&self) -> &PdfDocument<'static> {
        &self.inner
    }

    pub(crate) fn inner_mut(&mut self) -> &mut PdfDocument<'static> {
        &mut self.inner
    }

    pub(crate) fn page(&self, index: usize) -> Result<PdfPage<'_>> {
        let count = self.page_count();
        if index >= count {
            return Err(Error::NoSuchPage(index + 1, count));
        }
        self.inner
            .pages()
            .get(index as u16)
            .map_err(|e| Error::Render(format!("{}쪽을 열지 못했습니다: {e}", index + 1)))
    }

    /// 열었던 파일에 덮어쓴다. (Ctrl+S)
    ///
    /// 같은 폴더에 임시 파일로 먼저 쓰고 바꿔 넣는다. 중간에 실패해도 원본이 남는다.
    pub fn save(&mut self) -> Result<()> {
        let Some(path) = self.path.clone() else {
            return Err(Error::Save("새 문서입니다. 저장할 위치를 먼저 정해 주세요.".into()));
        };
        self.write_to(&path)?;
        self.dirty = false;
        Ok(())
    }

    /// 다른 이름으로 저장한다. 이후로는 이 경로가 기준이 된다.
    pub fn save_as(&mut self, path: impl AsRef<Path>) -> Result<()> {
        let path = path.as_ref().to_path_buf();
        self.write_to(&path)?;
        self.path = Some(path);
        self.dirty = false;
        Ok(())
    }

    /// 파일로 쓰기만 한다 (현재 경로·저장 상태를 바꾸지 않는다). 페이지 추출에 쓴다.
    pub fn write_to(&self, path: impl AsRef<Path>) -> Result<()> {
        let path = path.as_ref();
        replace_file_atomically(path, |tmp| {
            self.inner
                .save_to_file(tmp)
                .map_err(|e| Error::Save(format!("{} — {e}", tmp.display())))
        })
    }

    /// 바이트로 내보낸다. (메일 첨부·미리보기 등)
    pub fn to_bytes(&self) -> Result<Vec<u8>> {
        self.inner.save_to_bytes().map_err(|e| Error::Save(e.to_string()))
    }
}

/// 암호 문자열의 수명을 프로그램 끝까지 올린다.
///
/// pdfium-render 0.8 은 `password: Option<&'a str>` 로 암호의 수명을 문서 수명에
/// 묶는다. 문서를 구조체 필드로 들고 있으려면 `'static` 이어야 하므로 한 번 복사해
/// 흘려 둔다. 암호를 쓰는 경우에만, 문자열 하나뿐이다.
/// (암호 없는 문서는 아무것도 남기지 않는다 — 보통의 경우다)
fn persist_password(password: Option<&str>) -> Option<&'static str> {
    password.map(|s| &*Box::leak(s.to_owned().into_boxed_str()))
}

fn map_open_error(e: PdfiumError, password: Option<&str>) -> Error {
    // 암호 문제는 메시지로 뭉개지 않고 구분해서 알려 준다 — 쓰는 사람이 할 일이 다르다
    let needs_password = matches!(
        &e,
        PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError)
    );
    if needs_password {
        return if password.is_some() { Error::WrongPassword } else { Error::PasswordRequired };
    }
    Error::Open(e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn 없는_파일은_열리지_않는다() {
        if crate::find_pdfium().is_err() {
            eprintln!("PDFium 이 없어 건너뜀");
            return;
        }
        let e = Document::open("/없는/파일.pdf", None).unwrap_err();
        assert!(matches!(e, Error::Open(_)), "뜻밖의 오류: {e}");
    }
}
