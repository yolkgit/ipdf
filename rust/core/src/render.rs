//! 페이지를 그림으로 렌더링한다.

use crate::{Document, Error, Result};
use pdfium_render::prelude::*;

/// 화면에 보여 줄 때의 회전. 원본은 건드리지 않는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ViewRotation {
    #[default]
    None,
    Cw90,
    Cw180,
    Cw270,
}

impl ViewRotation {
    pub fn next_cw(self) -> Self {
        match self {
            Self::None => Self::Cw90,
            Self::Cw90 => Self::Cw180,
            Self::Cw180 => Self::Cw270,
            Self::Cw270 => Self::None,
        }
    }

    pub fn next_ccw(self) -> Self {
        match self {
            Self::None => Self::Cw270,
            Self::Cw270 => Self::Cw180,
            Self::Cw180 => Self::Cw90,
            Self::Cw90 => Self::None,
        }
    }

    /// 가로·세로가 뒤바뀌는 각도인지.
    pub fn swaps_axes(self) -> bool {
        matches!(self, Self::Cw90 | Self::Cw270)
    }

    fn to_pdfium(self) -> PdfPageRenderRotation {
        match self {
            Self::None => PdfPageRenderRotation::None,
            Self::Cw90 => PdfPageRenderRotation::Degrees90,
            Self::Cw180 => PdfPageRenderRotation::Degrees180,
            Self::Cw270 => PdfPageRenderRotation::Degrees270,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct RenderRequest {
    pub page: usize,
    /// 1.0 = 100%. 화면 배율과 기기 픽셀 비율을 곱해서 넣는다.
    pub scale: f32,
    pub rotation: ViewRotation,
    /// 주석(도장·서명·메모)을 함께 그릴지. 인쇄·미리보기에서는 켠다.
    pub with_annotations: bool,
}

impl RenderRequest {
    pub fn new(page: usize, scale: f32) -> Self {
        Self { page, scale, rotation: ViewRotation::None, with_annotations: true }
    }

    pub fn rotated(mut self, r: ViewRotation) -> Self {
        self.rotation = r;
        self
    }
}

/// 렌더링 결과 — RGBA 픽셀.
pub struct Rendered {
    pub width: u32,
    pub height: u32,
    /// 길이 = width × height × 4
    pub rgba: Vec<u8>,
}

impl Rendered {
    /// PNG 로 저장한다. (테스트와 내보내기에 쓴다)
    pub fn save_png(&self, path: impl AsRef<std::path::Path>) -> Result<()> {
        let img = image::RgbaImage::from_raw(self.width, self.height, self.rgba.clone())
            .ok_or_else(|| Error::Render("픽셀 크기가 맞지 않습니다".into()))?;
        img.save(path.as_ref())
            .map_err(|e| Error::Render(format!("PNG 로 저장하지 못했습니다: {e}")))
    }

    /// 거의 흰 픽셀의 비율. 0.0~1.0.
    ///
    /// "뭔가 그려졌는지" 가늠하는 데 쓴다. 빈 쪽은 1.0 에 가깝다.
    pub fn blank_ratio(&self) -> f32 {
        if self.rgba.is_empty() {
            return 1.0;
        }
        let mut near_white = 0usize;
        let total = self.rgba.len() / 4;
        for px in self.rgba.chunks_exact(4) {
            if px[0] > 245 && px[1] > 245 && px[2] > 245 {
                near_white += 1;
            }
        }
        near_white as f32 / total as f32
    }
}

/// 배율이 터무니없으면 메모리가 폭발한다. 쓸 만한 범위로 자른다.
const MIN_SCALE: f32 = 0.05;
const MAX_SCALE: f32 = 8.0;
/// 한 변의 최대 픽셀. 넘으면 배율을 줄인다. (A4 를 300dpi 로 뽑아도 3500 정도)
const MAX_SIDE: u32 = 10_000;

pub fn render(doc: &Document, req: RenderRequest) -> Result<Rendered> {
    let page = doc.page(req.page)?;

    let scale = req.scale.clamp(MIN_SCALE, MAX_SCALE);
    let (pw, ph) = (page.width().value, page.height().value);
    let (mut w, mut h) = if req.rotation.swaps_axes() {
        (ph * scale, pw * scale)
    } else {
        (pw * scale, ph * scale)
    };

    // 너무 크면 비율을 지키며 줄인다
    let longest = w.max(h);
    if longest > MAX_SIDE as f32 {
        let k = MAX_SIDE as f32 / longest;
        w *= k;
        h *= k;
    }

    let w = (w.round() as i32).max(1);
    let h = (h.round() as i32).max(1);

    let config = PdfRenderConfig::new()
        .set_target_width(w)
        .set_target_height(h)
        .rotate(req.rotation.to_pdfium(), false)
        .render_annotations(req.with_annotations);

    let bitmap = page
        .render_with_config(&config)
        .map_err(|e| Error::Render(format!("{}쪽 — {e}", req.page + 1)))?;

    let img = bitmap.as_image().into_rgba8();
    Ok(Rendered { width: img.width(), height: img.height(), rgba: img.into_raw() })
}

/// 썸네일 — 긴 쪽을 `max_side` 픽셀에 맞춘다.
pub fn render_thumbnail(doc: &Document, page: usize, max_side: u32) -> Result<Rendered> {
    let (w, h) = doc.page_size(page)?;
    let longest = w.max(h).max(1.0);
    let scale = max_side as f32 / longest;
    render(doc, RenderRequest { page, scale, rotation: ViewRotation::None, with_annotations: true })
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn 회전은_네_단계를_돈다() {
        let mut r = ViewRotation::None;
        for _ in 0..4 {
            r = r.next_cw();
        }
        assert_eq!(r, ViewRotation::None);

        let mut r = ViewRotation::None;
        for _ in 0..4 {
            r = r.next_ccw();
        }
        assert_eq!(r, ViewRotation::None);

        // 시계방향 한 번과 반시계 세 번은 같은 자리
        assert_eq!(
            ViewRotation::None.next_cw(),
            ViewRotation::None.next_ccw().next_ccw().next_ccw()
        );
    }

    #[test]
    fn 구십도와_이백칠십도만_가로세로가_바뀐다() {
        assert!(!ViewRotation::None.swaps_axes());
        assert!(ViewRotation::Cw90.swaps_axes());
        assert!(!ViewRotation::Cw180.swaps_axes());
        assert!(ViewRotation::Cw270.swaps_axes());
    }
}
