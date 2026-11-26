//! 쪽 관리 — 돌리기·지우기·복제·순서 바꾸기·빼내기·합치기.
//!
//! 쪽 번호는 안에서는 0부터, 사람에게 보일 때는 1부터다. 바깥으로 나가는
//! 오류 메시지만 1부터 쓴다.

use crate::{Document, Error, Result};
use pdfium_render::prelude::*;
use std::path::Path;

/// 쪽 순서를 손으로 바꿀 때 쓰는 목록. 원본 쪽 번호를 담는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageOrder(Vec<usize>);

impl PageOrder {
    pub fn identity(len: usize) -> Self {
        Self((0..len).collect())
    }

    pub fn as_slice(&self) -> &[usize] {
        &self.0
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// `from` 에 있는 쪽을 `to` 자리로 옮긴다. (썸네일 끌어놓기)
    ///
    /// 범위를 벗어나면 아무것도 하지 않는다 — 끌어놓기는 빗나가기 쉬워서
    /// 오류로 막기보다 조용히 무시하는 쪽이 쓰기 편하다.
    pub fn move_page(&mut self, from: usize, to: usize) {
        if from >= self.0.len() || to >= self.0.len() || from == to {
            return;
        }
        let v = self.0.remove(from);
        self.0.insert(to, v);
    }

    /// 여러 쪽을 `to` 자리 앞으로 한꺼번에 옮긴다. 고른 순서가 아니라
    /// **쪽 순서대로** 들어간다.
    pub fn move_pages(&mut self, selected: &[usize], to: usize) {
        let mut picks: Vec<usize> = selected.iter().copied().filter(|&i| i < self.0.len()).collect();
        picks.sort_unstable();
        picks.dedup();
        if picks.is_empty() {
            return;
        }

        // 옮기고 나면 자리 번호가 밀리므로, 기준점을 먼저 값으로 바꿔 둔다
        let anchor = self.0.get(to).copied();
        let moved: Vec<usize> = picks.iter().map(|&i| self.0[i]).collect();

        for &v in &moved {
            self.0.retain(|&x| x != v);
        }

        let insert_at = match anchor {
            Some(a) if !moved.contains(&a) => self.0.iter().position(|&x| x == a).unwrap_or(self.0.len()),
            _ => self.0.len(),
        };
        for (k, v) in moved.into_iter().enumerate() {
            self.0.insert(insert_at + k, v);
        }
    }
}

/// 쪽을 돌린다. **원본이 바뀐다.** (보기 회전은 `render::ViewRotation`)
pub fn rotate(doc: &mut Document, index: usize, clockwise: bool) -> Result<()> {
    let count = doc.page_count();
    if index >= count {
        return Err(Error::NoSuchPage(index + 1, count));
    }

    {
        let pages = doc.inner_mut().pages_mut();
        let mut page = pages
            .get(index as u16)
            .map_err(|e| Error::Save(format!("{}쪽을 열지 못했습니다: {e}", index + 1)))?;

        let now = page.rotation().unwrap_or(PdfPageRenderRotation::None);
        let next = if clockwise { turn_cw(now) } else { turn_ccw(now) };
        page.set_rotation(next);
    }
    doc.mark_dirty();
    Ok(())
}

fn turn_cw(r: PdfPageRenderRotation) -> PdfPageRenderRotation {
    use PdfPageRenderRotation::*;
    match r {
        None => Degrees90,
        Degrees90 => Degrees180,
        Degrees180 => Degrees270,
        Degrees270 => None,
    }
}

fn turn_ccw(r: PdfPageRenderRotation) -> PdfPageRenderRotation {
    use PdfPageRenderRotation::*;
    match r {
        None => Degrees270,
        Degrees270 => Degrees180,
        Degrees180 => Degrees90,
        Degrees90 => None,
    }
}

/// 여러 쪽을 지운다. 마지막 한 쪽은 남긴다 — 쪽이 없는 PDF 는 열리지 않는다.
pub fn delete(doc: &mut Document, indices: &[usize]) -> Result<usize> {
    let count = doc.page_count();
    let mut targets: Vec<usize> = indices.iter().copied().filter(|&i| i < count).collect();
    targets.sort_unstable();
    targets.dedup();

    if targets.is_empty() {
        return Ok(0);
    }
    if targets.len() >= count {
        return Err(Error::Save(
            "모든 쪽을 지울 수는 없습니다. 적어도 한 쪽은 남아야 합니다.".into(),
        ));
    }

    // 뒤에서부터 지운다 — 앞에서 지우면 뒤쪽 번호가 밀린다
    let mut removed = 0;
    for &i in targets.iter().rev() {
        let pages = doc.inner_mut().pages_mut();
        let page = pages
            .get(i as u16)
            .map_err(|e| Error::Save(format!("{}쪽을 열지 못했습니다: {e}", i + 1)))?;
        page.delete()
            .map_err(|e| Error::Save(format!("{}쪽을 지우지 못했습니다: {e}", i + 1)))?;
        removed += 1;
    }
    doc.mark_dirty();
    Ok(removed)
}

/// 쪽을 바로 뒤에 복제한다.
///
/// 한 문서를 읽으면서 같은 문서에 쓸 수는 없다(빌림 규칙에도, PDFium 에도 어긋난다).
/// 그래서 현재 상태를 임시 파일로 떠서 그것을 원본 삼아 복사한다. 복제는 자주
/// 하는 일이 아니므로 이 정도 비용은 괜찮다.
pub fn duplicate(doc: &mut Document, index: usize) -> Result<()> {
    let count = doc.page_count();
    if index >= count {
        return Err(Error::NoSuchPage(index + 1, count));
    }

    let tmp = temp_path("dup");
    doc.write_to(&tmp)?;
    let result = (|| {
        let src = Document::open(&tmp, None)?;
        doc.inner_mut()
            .pages_mut()
            .copy_page_range_from_document(
                src.inner(),
                (index as u16)..=(index as u16),
                (index + 1) as u16,
            )
            .map_err(|e| Error::Save(format!("{}쪽을 복제하지 못했습니다: {e}", index + 1)))
    })();
    let _ = std::fs::remove_file(&tmp);
    result?;

    doc.mark_dirty();
    Ok(())
}

/// 쪽 순서를 바꾼다. `order` 는 **새 순서대로 늘어놓은 원래 쪽 번호**다.
///
/// 예) `[2, 0, 1]` → 3번째 쪽이 맨 앞으로 온다.
///
/// PDFium 에는 쪽을 옮기는 기능이 없어서, 새 문서에 순서대로 옮겨 담은 뒤
/// 통째로 바꿔 넣는다. 그래서 바뀐 결과는 **파일로 저장해야** 남는다.
pub fn reorder(doc: &mut Document, order: &[usize]) -> Result<()> {
    let count = doc.page_count();

    // 들어온 순서가 온전한지 본다 — 빠지거나 겹치면 쪽이 사라진다
    if order.len() != count {
        return Err(Error::Save(format!(
            "쪽 순서가 맞지 않습니다. {count}쪽인데 {}개가 들어왔습니다.",
            order.len()
        )));
    }
    let mut seen = vec![false; count];
    for &i in order {
        if i >= count {
            return Err(Error::NoSuchPage(i + 1, count));
        }
        if seen[i] {
            return Err(Error::Save(format!("{}쪽이 두 번 들어 있습니다.", i + 1)));
        }
        seen[i] = true;
    }

    // 이미 그 순서면 아무것도 하지 않는다
    if order.iter().enumerate().all(|(k, &v)| k == v) {
        return Ok(());
    }

    let tmp = temp_path("order");
    doc.write_to(&tmp)?;
    let result = (|| -> Result<Document> {
        let src = Document::open(&tmp, None)?;
        let mut out = Document::new_empty()?;
        for (k, &i) in order.iter().enumerate() {
            out.inner_mut()
                .pages_mut()
                .copy_page_range_from_document(src.inner(), (i as u16)..=(i as u16), k as u16)
                .map_err(|e| Error::Save(format!("{}쪽을 옮기지 못했습니다: {e}", i + 1)))?;
        }
        Ok(out)
    })();
    let _ = std::fs::remove_file(&tmp);

    let mut new_doc = result?;
    // 새 문서로 갈아 끼우되, 원래 파일 경로와 '고쳤음' 표시는 이어 간다
    if let Some(path) = doc.path().map(|p| p.to_path_buf()) {
        new_doc.set_path(path);
    }
    new_doc.mark_dirty();
    *doc = new_doc;
    Ok(())
}

fn temp_path(tag: &str) -> std::path::PathBuf {
    use std::time::{SystemTime, UNIX_EPOCH};
    let n = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    std::env::temp_dir().join(format!("ipdf-{tag}-{}-{n}.pdf", std::process::id()))
}

/// 고른 쪽만 새 PDF 로 빼낸다.
pub fn extract_to_file(doc: &Document, indices: &[usize], out: impl AsRef<Path>) -> Result<usize> {
    let count = doc.page_count();
    let mut targets: Vec<usize> = indices.iter().copied().filter(|&i| i < count).collect();
    targets.sort_unstable();
    targets.dedup();
    if targets.is_empty() {
        return Err(Error::Save("빼낼 쪽을 고르지 않았습니다.".into()));
    }

    let mut new_doc = Document::new_empty()?;
    for (k, &i) in targets.iter().enumerate() {
        new_doc
            .inner_mut()
            .pages_mut()
            .copy_page_range_from_document(doc.inner(), (i as u16)..=(i as u16), k as u16)
            .map_err(|e| Error::Save(format!("{}쪽을 옮기지 못했습니다: {e}", i + 1)))?;
    }
    new_doc.write_to(out)?;
    Ok(targets.len())
}

/// 다른 PDF 를 뒤에 붙인다.
pub fn append_file(doc: &mut Document, other: impl AsRef<Path>, password: Option<&str>) -> Result<usize> {
    let other = Document::open(other, password)?;
    let added = other.page_count();
    if added == 0 {
        return Ok(0);
    }
    let at = doc.page_count() as u16;
    doc.inner_mut()
        .pages_mut()
        .copy_page_range_from_document(other.inner(), 0..=((added - 1) as u16), at)
        .map_err(|e| Error::Save(format!("붙이지 못했습니다: {e}")))?;
    doc.mark_dirty();
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;


    // ── 순서 바꾸기는 PDFium 없이도 테스트할 수 있다 ──────────────

    #[test]
    fn 처음_순서는_그대로다() {
        assert_eq!(PageOrder::identity(3).as_slice(), &[0, 1, 2]);
        assert!(PageOrder::identity(0).is_empty());
    }

    #[test]
    fn 한_쪽을_옮긴다() {
        let mut o = PageOrder::identity(5);
        o.move_page(0, 2);
        assert_eq!(o.as_slice(), &[1, 2, 0, 3, 4]);

        let mut o = PageOrder::identity(5);
        o.move_page(4, 0);
        assert_eq!(o.as_slice(), &[4, 0, 1, 2, 3]);
    }

    #[test]
    fn 빗나간_끌어놓기는_무시된다() {
        let mut o = PageOrder::identity(3);
        let before = o.clone();
        o.move_page(0, 0); // 제자리
        o.move_page(9, 1); // 없는 쪽
        o.move_page(1, 9); // 없는 자리
        assert_eq!(o, before);
    }

    #[test]
    fn 여러_쪽을_쪽_순서대로_옮긴다() {
        // 3,1 을 골라 0 번 자리로 → 고른 순서가 아니라 쪽 순서(1,3)로 들어간다
        let mut o = PageOrder::identity(5);
        o.move_pages(&[3, 1], 0);
        assert_eq!(o.as_slice(), &[1, 3, 0, 2, 4]);
    }

    #[test]
    fn 여러_쪽을_끝으로_옮긴다() {
        let mut o = PageOrder::identity(4);
        o.move_pages(&[0, 1], 3);
        assert_eq!(o.as_slice(), &[2, 0, 1, 3]);
    }

    #[test]
    fn 겹치거나_없는_쪽은_걸러진다() {
        let mut o = PageOrder::identity(3);
        o.move_pages(&[1, 1, 99], 0);
        assert_eq!(o.as_slice(), &[1, 0, 2]);
    }

    // ── 아래는 PDFium 과 테스트 PDF 가 있어야 돈다 ────────────────
}
