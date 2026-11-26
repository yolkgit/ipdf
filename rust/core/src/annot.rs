//! 주석 — 도장·서명·텍스트·펜·형광펜·네모.
//!
//! 화면에서는 가볍게 그려 두었다가, 저장하거나 인쇄할 때 PDF 안에 **구워 넣는다**
//! (flatten). 구워 넣은 뒤에는 어떤 PDF 뷰어에서 열어도 똑같이 보인다.
//!
//! ## 좌표
//!
//! 주석의 좌표는 **화면과 같은 방식**(왼쪽 위가 0,0, 아래로 갈수록 y 증가)으로
//! 담는다. 화면에서 찍은 자리를 그대로 쓸 수 있어야 하기 때문이다.
//! PDF 는 왼쪽 **아래**가 원점이므로, 구워 넣을 때 뒤집는다(`to_pdf_y`).
//! 단위는 둘 다 포인트(pt, 1/72인치)다.

use crate::{Document, Error, Result};
use pdfium_render::prelude::*;
use std::path::{Path, PathBuf};

/// 색 (0~255). `a` 는 불투명도 — 형광펜은 낮게 준다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Color {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Color {
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }
    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const RED: Self = Self::rgb(220, 40, 40);
    pub const BLUE: Self = Self::rgb(40, 90, 220);
    /// 형광펜 노랑 — 글자가 비쳐야 하므로 반투명
    pub const HIGHLIGHT: Self = Self::rgba(255, 230, 0, 110);

    fn to_pdf(self) -> PdfColor {
        PdfColor::new(self.r, self.g, self.b, self.a)
    }
}

/// 화면 좌표 기준의 네모. (왼쪽 위 x, y / 너비, 높이)
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn new(x: f32, y: f32, w: f32, h: f32) -> Self {
        Self { x, y, w, h }
    }

    /// 두 점으로 만든다. 어느 쪽부터 끌든 바르게 선다.
    pub fn from_corners(x1: f32, y1: f32, x2: f32, y2: f32) -> Self {
        Self {
            x: x1.min(x2),
            y: y1.min(y2),
            w: (x2 - x1).abs(),
            h: (y2 - y1).abs(),
        }
    }

    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x <= self.x + self.w && y >= self.y && y <= self.y + self.h
    }

    /// PDF 좌표(왼쪽 아래 원점)의 사각형으로 바꾼다.
    fn to_pdf_rect(self, page_height: f32) -> PdfRect {
        PdfRect::new(
            PdfPoints::new(page_height - (self.y + self.h)), // bottom
            PdfPoints::new(self.x),                          // left
            PdfPoints::new(page_height - self.y),            // top
            PdfPoints::new(self.x + self.w),                 // right
        )
    }
}

/// 화면 y → PDF y
fn to_pdf_y(y: f32, page_height: f32) -> f32 {
    page_height - y
}

/// 한 쪽 위에 올려 둔 표시 하나.
#[derive(Debug, Clone)]
pub enum Annot {
    /// 도장·서명 — 그림을 올린다
    Stamp {
        page: usize,
        rect: Rect,
        /// 시계방향 회전(도). 도장을 비뚤게 찍을 때 쓴다.
        rotation_deg: f32,
        image: image::DynamicImage,
    },
    /// 글상자
    Text {
        page: usize,
        /// 글자가 앉는 자리 (왼쪽 **위**)
        x: f32,
        y: f32,
        size: f32,
        color: Color,
        content: String,
    },
    /// 펜 자국 — 이어 그린 점들
    Ink {
        page: usize,
        points: Vec<(f32, f32)>,
        width: f32,
        color: Color,
    },
    /// 형광펜 — 반투명 네모
    Highlight { page: usize, rect: Rect, color: Color },
    /// 네모 (테두리/채움)
    Rect {
        page: usize,
        rect: Rect,
        stroke: Option<Color>,
        stroke_width: f32,
        fill: Option<Color>,
    },
}

impl Annot {
    pub fn page(&self) -> usize {
        match self {
            Annot::Stamp { page, .. }
            | Annot::Text { page, .. }
            | Annot::Ink { page, .. }
            | Annot::Highlight { page, .. }
            | Annot::Rect { page, .. } => *page,
        }
    }

    /// 화면에서 이 표시를 감싸는 네모. 고르기·지우기 판정에 쓴다.
    pub fn bounds(&self) -> Rect {
        match self {
            Annot::Stamp { rect, .. } | Annot::Highlight { rect, .. } | Annot::Rect { rect, .. } => *rect,
            Annot::Text { x, y, size, content, .. } => {
                // 글자 폭은 대략치로 본다 (정확한 폭은 글꼴을 열어야 알 수 있다)
                let lines = content.lines().count().max(1) as f32;
                let longest = content.lines().map(str::chars).map(Iterator::count).max().unwrap_or(0) as f32;
                Rect::new(*x, *y, longest * size * 0.62, lines * size * 1.3)
            }
            Annot::Ink { points, width, .. } => {
                if points.is_empty() {
                    return Rect::new(0.0, 0.0, 0.0, 0.0);
                }
                let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
                for &(x, y) in points {
                    x0 = x0.min(x);
                    y0 = y0.min(y);
                    x1 = x1.max(x);
                    y1 = y1.max(y);
                }
                let pad = width / 2.0;
                Rect::new(x0 - pad, y0 - pad, (x1 - x0) + width, (y1 - y0) + width)
            }
        }
    }

    /// 표시 전체를 옮긴다.
    pub fn translate(&mut self, dx: f32, dy: f32) {
        match self {
            Annot::Stamp { rect, .. } | Annot::Highlight { rect, .. } | Annot::Rect { rect, .. } => {
                rect.x += dx;
                rect.y += dy;
            }
            Annot::Text { x, y, .. } => {
                *x += dx;
                *y += dy;
            }
            Annot::Ink { points, .. } => {
                for p in points.iter_mut() {
                    p.0 += dx;
                    p.1 += dy;
                }
            }
        }
    }
}

/// 글꼴을 어디서 가져올지. 한글을 쓰려면 TrueType 글꼴이 있어야 한다.
#[derive(Debug, Clone, Default)]
pub enum FontSource {
    /// PDFium 내장 Helvetica — **한글이 나오지 않는다**. 영문·숫자 전용.
    #[default]
    Builtin,
    /// TrueType 글꼴 파일 (맑은 고딕, 나눔고딕 등)
    TrueType(PathBuf),
}

/// 주석을 PDF 안에 구워 넣는다.
///
/// 넣은 뒤에는 되돌릴 수 없다 — 원본을 지키려면 `save_as` 로 다른 이름에 저장할 것.
/// 글상자에 한글이 있는데 `font` 가 `Builtin` 이면 글자가 빠지므로 미리 막는다.
pub fn flatten(doc: &mut Document, annots: &[Annot], font: &FontSource) -> Result<usize> {
    if annots.is_empty() {
        return Ok(0);
    }

    let page_count = doc.page_count();
    let has_korean_text = annots.iter().any(|a| match a {
        Annot::Text { content, .. } => content.chars().any(is_non_latin),
        _ => false,
    });
    if has_korean_text && matches!(font, FontSource::Builtin) {
        return Err(Error::Save(
            "한글이 든 글상자를 넣으려면 글꼴이 필요합니다.\n  \
             설정에서 글꼴 파일(예: C:\\Windows\\Fonts\\malgun.ttf)을 지정해 주세요."
                .into(),
        ));
    }

    // 글꼴은 문서마다 한 번만 올린다
    let font_token = match font {
        FontSource::Builtin => doc.inner_mut().fonts_mut().helvetica(),
        FontSource::TrueType(path) => {
            if !path.is_file() {
                return Err(Error::Save(format!("글꼴 파일이 없습니다: {}", path.display())));
            }
            doc.inner_mut()
                .fonts_mut()
                // CID 글꼴로 올려야 한글처럼 글자가 많은 문자집합이 들어간다
                .load_true_type_from_file(path.as_path(), true)
                .map_err(|e| Error::Save(format!("글꼴을 읽지 못했습니다: {e}")))?
        }
    };

    let mut done = 0;
    for annot in annots {
        let page_index = annot.page();
        if page_index >= page_count {
            continue; // 지워진 쪽에 붙어 있던 표시는 조용히 건너뛴다
        }
        write_one(doc, annot, page_index, font_token)?;
        done += 1;
    }

    if done > 0 {
        doc.mark_dirty();
    }
    Ok(done)
}

/// 라틴 문자·숫자·흔한 기호 바깥인지 — 내장 글꼴로 안 되는 글자인지 가린다.
fn is_non_latin(c: char) -> bool {
    !(c.is_ascii() || c.is_whitespace())
}

fn write_one(
    doc: &mut Document,
    annot: &Annot,
    page_index: usize,
    font: PdfFontToken,
) -> Result<()> {
    // 쪽 높이를 먼저 읽는다 (좌표를 뒤집는 데 쓴다)
    let page_height = doc.page_size(page_index)?.1;

    // 객체는 문서에 속하므로 문서 참조가 필요하다.
    // 같은 문서를 읽으며 쓰는 셈이지만, 객체를 만든 뒤 바로 페이지에 넘기므로
    // 겹치는 구간이 없다. 빌림 규칙을 지키려고 단계를 나눈다.
    enum Built<'a> {
        Path(PdfPagePathObject<'a>),
        Text(PdfPageTextObject<'a>),
        Image(PdfPageImageObject<'a>),
        Paths(Vec<PdfPagePathObject<'a>>),
    }

    let built = {
        let d: &PdfDocument<'static> = doc.inner();
        match annot {
            Annot::Highlight { rect, color, .. } => Built::Path(
                PdfPagePathObject::new_rect(d, rect.to_pdf_rect(page_height), None, None, Some(color.to_pdf()))
                    .map_err(|e| Error::Save(format!("형광펜을 넣지 못했습니다: {e}")))?,
            ),

            Annot::Rect { rect, stroke, stroke_width, fill, .. } => Built::Path(
                PdfPagePathObject::new_rect(
                    d,
                    rect.to_pdf_rect(page_height),
                    stroke.map(Color::to_pdf),
                    Some(PdfPoints::new(*stroke_width)),
                    fill.map(Color::to_pdf),
                )
                .map_err(|e| Error::Save(format!("네모를 넣지 못했습니다: {e}")))?,
            ),

            Annot::Text { x, y, size, color, content, .. } => {
                let mut t = PdfPageTextObject::new(d, content, font, PdfPoints::new(*size))
                    .map_err(|e| Error::Save(format!("글상자를 넣지 못했습니다: {e}")))?;
                t.set_fill_color(color.to_pdf())
                    .map_err(|e| Error::Save(format!("글자 색을 바꾸지 못했습니다: {e}")))?;
                // 글자는 밑선(baseline) 기준이라, 화면에서 찍은 '왼쪽 위' 에 맞춰 내려 준다
                t.translate(PdfPoints::new(*x), PdfPoints::new(to_pdf_y(*y + *size, page_height)))
                    .map_err(|e| Error::Save(format!("글상자를 옮기지 못했습니다: {e}")))?;
                Built::Text(t)
            }

            Annot::Stamp { rect, rotation_deg, image, .. } => {
                let mut img = PdfPageImageObject::new(d, image)
                    .map_err(|e| Error::Save(format!("도장을 넣지 못했습니다: {e}")))?;
                // 이미지 객체는 1×1 단위로 들어오므로, 배율이 곧 포인트 크기가 된다
                img.scale(rect.w, rect.h)
                    .map_err(|e| Error::Save(format!("도장 크기를 맞추지 못했습니다: {e}")))?;
                if rotation_deg.abs() > 0.01 {
                    img.rotate_clockwise_degrees(*rotation_deg)
                        .map_err(|e| Error::Save(format!("도장을 돌리지 못했습니다: {e}")))?;
                }
                img.translate(
                    PdfPoints::new(rect.x),
                    PdfPoints::new(to_pdf_y(rect.y + rect.h, page_height)),
                )
                .map_err(|e| Error::Save(format!("도장을 옮기지 못했습니다: {e}")))?;
                Built::Image(img)
            }

            Annot::Ink { points, width, color, .. } => {
                // 점을 이어 선분으로 넣는다. 점이 하나뿐이면 아주 짧은 선으로 점을 찍는다.
                let mut segs = Vec::new();
                if points.len() == 1 {
                    let (x, y) = points[0];
                    segs.push(
                        PdfPagePathObject::new_line(
                            d,
                            PdfPoints::new(x), PdfPoints::new(to_pdf_y(y, page_height)),
                            PdfPoints::new(x + 0.1), PdfPoints::new(to_pdf_y(y, page_height)),
                            color.to_pdf(),
                            PdfPoints::new(*width),
                        )
                        .map_err(|e| Error::Save(format!("펜 자국을 넣지 못했습니다: {e}")))?,
                    );
                }
                for pair in points.windows(2) {
                    let (x1, y1) = pair[0];
                    let (x2, y2) = pair[1];
                    segs.push(
                        PdfPagePathObject::new_line(
                            d,
                            PdfPoints::new(x1), PdfPoints::new(to_pdf_y(y1, page_height)),
                            PdfPoints::new(x2), PdfPoints::new(to_pdf_y(y2, page_height)),
                            color.to_pdf(),
                            PdfPoints::new(*width),
                        )
                        .map_err(|e| Error::Save(format!("펜 자국을 넣지 못했습니다: {e}")))?,
                    );
                }
                Built::Paths(segs)
            }
        }
    };

    let pages = doc.inner_mut().pages_mut();
    let mut page = pages
        .get(page_index as u16)
        .map_err(|e| Error::Save(format!("{}쪽을 열지 못했습니다: {e}", page_index + 1)))?;
    let objects = page.objects_mut();

    // 클로저로 묶으면 객체와 쪽의 수명이 따로 추론돼 맞지 않는다. 그대로 펼쳐 쓴다.
    let on_err = |e: PdfiumError| Error::Save(format!("쪽에 넣지 못했습니다: {e}"));
    match built {
        Built::Path(p) => {
            objects.add_object(p.into()).map_err(on_err)?;
        }
        Built::Text(t) => {
            objects.add_object(t.into()).map_err(on_err)?;
        }
        Built::Image(i) => {
            objects.add_object(i.into()).map_err(on_err)?;
        }
        Built::Paths(ps) => {
            for p in ps {
                objects.add_object(p.into()).map_err(on_err)?;
            }
        }
    }

    Ok(())
}

/// 글꼴을 찾는다 — 한글 글상자에 쓴다. 화면 글꼴과 같은 것을 쓰면 보이는 대로 나온다.
pub fn find_system_korean_font() -> Option<PathBuf> {
    const CANDIDATES: &[&str] = &[
        r"C:\Windows\Fonts\malgun.ttf",
        r"C:\Windows\Fonts\gulim.ttc",
        "/System/Library/Fonts/AppleSDGothicNeo.ttc",
        "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansKR-Regular.ttf",
    ];
    if let Ok(v) = std::env::var("IPDF_FONT") {
        let p = PathBuf::from(v);
        if p.is_file() {
            return Some(p);
        }
    }
    CANDIDATES.iter().map(Path::new).find(|p| p.is_file()).map(Path::to_path_buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 두_점으로_네모를_만들면_어느_방향이든_바로_선다() {
        let a = Rect::from_corners(10.0, 20.0, 50.0, 80.0);
        let b = Rect::from_corners(50.0, 80.0, 10.0, 20.0);
        assert_eq!(a, b);
        assert_eq!(a, Rect::new(10.0, 20.0, 40.0, 60.0));
    }

    #[test]
    fn 네모_안인지_가린다() {
        let r = Rect::new(10.0, 10.0, 100.0, 50.0);
        assert!(r.contains(10.0, 10.0));
        assert!(r.contains(60.0, 35.0));
        assert!(r.contains(110.0, 60.0));
        assert!(!r.contains(9.9, 35.0));
        assert!(!r.contains(60.0, 61.0));
    }

    #[test]
    fn 화면_좌표가_pdf_좌표로_뒤집힌다() {
        // A4 높이 842. 화면 위에서 100 인 곳은 PDF 로는 아래에서 742.
        assert!((to_pdf_y(100.0, 842.0) - 742.0).abs() < 0.001);
        // 맨 위(0)는 PDF 의 맨 위(842)
        assert!((to_pdf_y(0.0, 842.0) - 842.0).abs() < 0.001);
    }

    #[test]
    fn 네모도_뒤집혀서_들어간다() {
        let r = Rect::new(50.0, 100.0, 200.0, 30.0);
        let p = r.to_pdf_rect(842.0);
        assert!((p.left.value - 50.0).abs() < 0.001);
        assert!((p.right.value - 250.0).abs() < 0.001);
        // 화면에서 y=100~130 → PDF 에서 712~742
        assert!((p.top.value - 742.0).abs() < 0.001);
        assert!((p.bottom.value - 712.0).abs() < 0.001);
        assert!(p.top.value > p.bottom.value, "위아래가 뒤집혔다");
    }

    #[test]
    fn 펜_자국의_둘레를_구한다() {
        let ink = Annot::Ink {
            page: 0,
            points: vec![(10.0, 10.0), (50.0, 30.0), (20.0, 60.0)],
            width: 4.0,
            color: Color::BLACK,
        };
        let b = ink.bounds();
        assert!((b.x - 8.0).abs() < 0.01, "{b:?}");
        assert!((b.y - 8.0).abs() < 0.01, "{b:?}");
        assert!((b.w - 44.0).abs() < 0.01, "{b:?}");
        assert!((b.h - 54.0).abs() < 0.01, "{b:?}");
    }

    #[test]
    fn 점이_없는_펜_자국도_멈추지_않는다() {
        let ink = Annot::Ink { page: 0, points: vec![], width: 2.0, color: Color::BLACK };
        let b = ink.bounds();
        assert_eq!((b.w, b.h), (0.0, 0.0));
    }

    #[test]
    fn 표시를_옮기면_좌표가_따라온다() {
        let mut ink = Annot::Ink {
            page: 0,
            points: vec![(10.0, 10.0), (20.0, 20.0)],
            width: 2.0,
            color: Color::BLACK,
        };
        ink.translate(5.0, -3.0);
        match &ink {
            Annot::Ink { points, .. } => {
                assert_eq!(points[0], (15.0, 7.0));
                assert_eq!(points[1], (25.0, 17.0));
            }
            _ => unreachable!(),
        }

        let mut st = Annot::Text {
            page: 0, x: 100.0, y: 200.0, size: 12.0,
            color: Color::BLACK, content: "가".into(),
        };
        st.translate(-10.0, 10.0);
        match &st {
            Annot::Text { x, y, .. } => assert_eq!((*x, *y), (90.0, 210.0)),
            _ => unreachable!(),
        }
    }

    #[test]
    fn 형광펜은_반투명이다() {
        assert!(Color::HIGHLIGHT.a < 200, "글자가 가려진다");
        assert_eq!(Color::BLACK.a, 255);
    }

    #[test]
    fn 한글_글상자는_글꼴_없이_넣지_못한다() {
        // flatten 을 부르지 않고 판정만 확인한다
        assert!(is_non_latin('가'));
        assert!(is_non_latin('漢'));
        assert!(!is_non_latin('A'));
        assert!(!is_non_latin('1'));
        assert!(!is_non_latin(' '));
        assert!(!is_non_latin('.'));
    }
}
