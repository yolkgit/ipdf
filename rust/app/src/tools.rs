//! 편집 도구 — 무엇을 그리는 중인지, 화면 좌표를 PDF 좌표로 어떻게 바꾸는지.
//!
//! egui 를 모른다. 그래서 창 없이 테스트할 수 있다.

use ipdf_core::annot::{Annot, Color, Rect};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Tool {
    /// 고르기·옮기기
    #[default]
    Select,
    /// 펜
    Pen,
    /// 형광펜
    Highlight,
    /// 글상자
    Text,
    /// 네모
    Rect,
    /// 도장·서명 (보관함에서 고른 것을 찍는다)
    Stamp,
}

impl Tool {
    pub fn label(self) -> &'static str {
        match self {
            Tool::Select => "고르기",
            Tool::Pen => "펜",
            Tool::Highlight => "형광펜",
            Tool::Text => "글상자",
            Tool::Rect => "네모",
            Tool::Stamp => "도장",
        }
    }

    /// 끌어서 그리는 도구인지 (눌렀다 떼는 동안 모양이 정해진다)
    pub fn is_drag_tool(self) -> bool {
        matches!(self, Tool::Pen | Tool::Highlight | Tool::Rect)
    }
}

/// 도구 설정 — 굵기와 색.
#[derive(Debug, Clone)]
pub struct ToolSettings {
    pub pen_width: f32,
    pub pen_color: Color,
    pub highlight_color: Color,
    pub rect_stroke: Color,
    pub rect_width: f32,
    pub rect_filled: bool,
    pub text_size: f32,
    pub text_color: Color,
    /// 도장을 찍을 때의 너비(pt). 높이는 그림 비율대로 맞춘다.
    pub stamp_width: f32,
    pub stamp_rotation: f32,
}

impl Default for ToolSettings {
    fn default() -> Self {
        Self {
            pen_width: 2.0,
            pen_color: Color::RED,
            highlight_color: Color::HIGHLIGHT,
            rect_stroke: Color::RED,
            rect_width: 2.0,
            rect_filled: false,
            text_size: 14.0,
            text_color: Color::BLACK,
            stamp_width: 80.0,
            stamp_rotation: 0.0,
        }
    }
}

/// 지금 끌고 있는 중인 것.
#[derive(Debug, Clone)]
pub enum Drawing {
    /// 펜 — 지나온 점들
    Ink { page: usize, points: Vec<(f32, f32)> },
    /// 형광펜·네모 — 시작점과 지금 점
    Box { page: usize, start: (f32, f32), now: (f32, f32) },
}

impl Drawing {
    pub fn page(&self) -> usize {
        match self {
            Drawing::Ink { page, .. } | Drawing::Box { page, .. } => *page,
        }
    }
}

/// 화면 위치 ↔ PDF 좌표.
///
/// `origin` 은 쪽 그림의 왼쪽 위가 화면 어디에 있는지, `zoom` 은 배율이다.
/// 보기 회전이 걸려 있으면 변환이 어긋나므로, 그때는 편집을 막는다(`editable`).
#[derive(Debug, Clone, Copy)]
pub struct PageMap {
    pub origin: (f32, f32),
    pub zoom: f32,
    pub page_size: (f32, f32),
}

impl PageMap {
    /// 화면 위치 → PDF 좌표(왼쪽 위 0,0 기준). 쪽 밖이면 `None`.
    pub fn to_pdf(&self, screen: (f32, f32)) -> Option<(f32, f32)> {
        if self.zoom <= 0.0 {
            return None;
        }
        let x = (screen.0 - self.origin.0) / self.zoom;
        let y = (screen.1 - self.origin.1) / self.zoom;
        if x < 0.0 || y < 0.0 || x > self.page_size.0 || y > self.page_size.1 {
            return None;
        }
        Some((x, y))
    }

    /// 쪽 밖이어도 가장 가까운 자리로 맞춰 돌려준다. 끌다가 벗어났을 때 쓴다.
    pub fn to_pdf_clamped(&self, screen: (f32, f32)) -> (f32, f32) {
        let x = ((screen.0 - self.origin.0) / self.zoom).clamp(0.0, self.page_size.0);
        let y = ((screen.1 - self.origin.1) / self.zoom).clamp(0.0, self.page_size.1);
        (x, y)
    }

    /// PDF 좌표 → 화면 위치
    pub fn to_screen(&self, pdf: (f32, f32)) -> (f32, f32) {
        (self.origin.0 + pdf.0 * self.zoom, self.origin.1 + pdf.1 * self.zoom)
    }

    /// PDF 길이 → 화면 길이
    pub fn len_to_screen(&self, len: f32) -> f32 {
        len * self.zoom
    }
}

/// 끌기를 마치고 주석으로 바꾼다. 너무 작으면 `None` (잘못 누른 것으로 본다).
pub fn finish(drawing: &Drawing, tool: Tool, s: &ToolSettings) -> Option<Annot> {
    const MIN_SIZE: f32 = 3.0;

    match drawing {
        Drawing::Ink { page, points } => {
            if points.len() < 2 {
                return None;
            }
            Some(Annot::Ink {
                page: *page,
                points: points.clone(),
                width: s.pen_width,
                color: s.pen_color,
            })
        }
        Drawing::Box { page, start, now } => {
            let rect = Rect::from_corners(start.0, start.1, now.0, now.1);
            if rect.w < MIN_SIZE || rect.h < MIN_SIZE {
                return None;
            }
            match tool {
                Tool::Highlight => Some(Annot::Highlight {
                    page: *page,
                    rect,
                    color: s.highlight_color,
                }),
                Tool::Rect => Some(Annot::Rect {
                    page: *page,
                    rect,
                    stroke: Some(s.rect_stroke),
                    stroke_width: s.rect_width,
                    fill: if s.rect_filled { Some(s.rect_stroke) } else { None },
                }),
                _ => None,
            }
        }
    }
}

/// 펜이 지나온 점을 줄인다. 너무 촘촘하면 PDF 가 커지고 느려진다.
pub fn thin_points(points: &[(f32, f32)], min_gap: f32) -> Vec<(f32, f32)> {
    let mut out: Vec<(f32, f32)> = Vec::with_capacity(points.len());
    for &p in points {
        match out.last() {
            Some(&last) => {
                let d = ((p.0 - last.0).powi(2) + (p.1 - last.1).powi(2)).sqrt();
                if d >= min_gap {
                    out.push(p);
                }
            }
            None => out.push(p),
        }
    }
    // 마지막 점은 살려 둔다 — 획이 끊겨 보이지 않게
    if let (Some(&last_in), Some(&last_out)) = (points.last(), out.last()) {
        if last_in != last_out {
            out.push(last_in);
        }
    }
    out
}

/// 그 자리에 있는 주석 중 **가장 위에 있는 것**을 찾는다 (나중에 넣은 것이 위).
pub fn hit_test(annots: &[Annot], page: usize, pdf: (f32, f32)) -> Option<usize> {
    annots
        .iter()
        .enumerate()
        .rev()
        .find(|(_, a)| a.page() == page && a.bounds().contains(pdf.0, pdf.1))
        .map(|(i, _)| i)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map() -> PageMap {
        // 쪽 그림이 화면 (100, 50) 에서 시작하고 2배로 보이는 상황
        PageMap { origin: (100.0, 50.0), zoom: 2.0, page_size: (595.0, 842.0) }
    }

    #[test]
    fn 화면_위치가_pdf_좌표로_바뀐다() {
        let m = map();
        // 쪽의 왼쪽 위
        assert_eq!(m.to_pdf((100.0, 50.0)), Some((0.0, 0.0)));
        // 2배이므로 화면에서 200 간 것은 PDF 로 100
        assert_eq!(m.to_pdf((300.0, 250.0)), Some((100.0, 100.0)));
    }

    #[test]
    fn 쪽_밖은_받지_않는다() {
        let m = map();
        assert_eq!(m.to_pdf((99.0, 50.0)), None, "왼쪽 밖");
        assert_eq!(m.to_pdf((100.0, 49.0)), None, "위쪽 밖");
        // 오른쪽 끝(595pt * 2 = 1190) 을 넘으면
        assert_eq!(m.to_pdf((100.0 + 1191.0, 50.0)), None, "오른쪽 밖");
    }

    #[test]
    fn 끌다가_벗어나도_가장자리로_맞춘다() {
        let m = map();
        assert_eq!(m.to_pdf_clamped((0.0, 0.0)), (0.0, 0.0));
        let (x, y) = m.to_pdf_clamped((99999.0, 99999.0));
        assert_eq!((x, y), (595.0, 842.0));
    }

    #[test]
    fn 오가는_변환이_맞아떨어진다() {
        let m = map();
        let pdf = (123.0, 456.0);
        let screen = m.to_screen(pdf);
        let back = m.to_pdf(screen).unwrap();
        assert!((back.0 - pdf.0).abs() < 0.001, "{back:?}");
        assert!((back.1 - pdf.1).abs() < 0.001, "{back:?}");
    }

    #[test]
    fn 너무_작게_끈_것은_버린다() {
        let s = ToolSettings::default();
        let tiny = Drawing::Box { page: 0, start: (10.0, 10.0), now: (11.0, 11.0) };
        assert!(finish(&tiny, Tool::Rect, &s).is_none(), "잘못 누른 것이 남았다");

        let ok = Drawing::Box { page: 0, start: (10.0, 10.0), now: (60.0, 40.0) };
        assert!(finish(&ok, Tool::Rect, &s).is_some());
    }

    #[test]
    fn 점_하나짜리_펜은_버린다() {
        let s = ToolSettings::default();
        let one = Drawing::Ink { page: 0, points: vec![(5.0, 5.0)] };
        assert!(finish(&one, Tool::Pen, &s).is_none());

        let two = Drawing::Ink { page: 0, points: vec![(5.0, 5.0), (20.0, 30.0)] };
        assert!(matches!(finish(&two, Tool::Pen, &s), Some(Annot::Ink { .. })));
    }

    #[test]
    fn 형광펜과_네모가_제대로_만들어진다() {
        let s = ToolSettings::default();
        let d = Drawing::Box { page: 2, start: (50.0, 100.0), now: (250.0, 130.0) };

        match finish(&d, Tool::Highlight, &s).unwrap() {
            Annot::Highlight { page, rect, color } => {
                assert_eq!(page, 2);
                assert_eq!(rect, Rect::new(50.0, 100.0, 200.0, 30.0));
                assert!(color.a < 200, "형광펜이 불투명하다");
            }
            other => panic!("{other:?}"),
        }

        match finish(&d, Tool::Rect, &s).unwrap() {
            Annot::Rect { stroke, fill, .. } => {
                assert!(stroke.is_some());
                assert!(fill.is_none(), "기본은 테두리만이어야 한다");
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn 거꾸로_끌어도_네모가_바로_선다() {
        let s = ToolSettings::default();
        let d = Drawing::Box { page: 0, start: (250.0, 130.0), now: (50.0, 100.0) };
        match finish(&d, Tool::Rect, &s).unwrap() {
            Annot::Rect { rect, .. } => assert_eq!(rect, Rect::new(50.0, 100.0, 200.0, 30.0)),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn 촘촘한_점을_줄인다() {
        let dense: Vec<(f32, f32)> = (0..100).map(|i| (i as f32 * 0.5, 0.0)).collect();
        let thinned = thin_points(&dense, 2.0);
        assert!(thinned.len() < dense.len() / 3, "{}개나 남았다", thinned.len());
        // 처음과 끝은 지킨다
        assert_eq!(thinned.first(), dense.first());
        assert_eq!(thinned.last(), dense.last());
    }

    #[test]
    fn 점이_없거나_하나여도_멈추지_않는다() {
        assert!(thin_points(&[], 2.0).is_empty());
        assert_eq!(thin_points(&[(1.0, 1.0)], 2.0), vec![(1.0, 1.0)]);
    }

    #[test]
    fn 겹친_주석은_위에_있는_것이_잡힌다() {
        let annots = vec![
            Annot::Rect {
                page: 0, rect: Rect::new(0.0, 0.0, 100.0, 100.0),
                stroke: None, stroke_width: 1.0, fill: None,
            },
            Annot::Highlight {
                page: 0, rect: Rect::new(20.0, 20.0, 40.0, 40.0),
                color: Color::HIGHLIGHT,
            },
        ];
        // 둘 다 걸치는 자리 → 나중에 넣은 1번
        assert_eq!(hit_test(&annots, 0, (30.0, 30.0)), Some(1));
        // 아래 것만 걸치는 자리
        assert_eq!(hit_test(&annots, 0, (90.0, 90.0)), Some(0));
        // 아무것도 없는 자리
        assert_eq!(hit_test(&annots, 0, (200.0, 200.0)), None);
        // 다른 쪽
        assert_eq!(hit_test(&annots, 1, (30.0, 30.0)), None);
    }

    #[test]
    fn 끌어서_그리는_도구를_가린다() {
        assert!(Tool::Pen.is_drag_tool());
        assert!(Tool::Highlight.is_drag_tool());
        assert!(Tool::Rect.is_drag_tool());
        assert!(!Tool::Select.is_drag_tool());
        assert!(!Tool::Text.is_drag_tool());
        assert!(!Tool::Stamp.is_drag_tool());
    }
}
