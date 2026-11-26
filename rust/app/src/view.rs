//! 화면 상태 — 지금 몇 쪽인지, 배율은 얼마인지, 무엇을 골랐는지.
//!
//! egui 를 모른다. 그래서 화면 없이 테스트할 수 있다.

use ipdf_core::render::ViewRotation;

/// 배율 고르개에 넣을 단계. 기존 iPDF 와 같은 값이다.
pub const ZOOM_STEPS: &[f32] = &[0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0];

pub const MIN_ZOOM: f32 = 0.5;
pub const MAX_ZOOM: f32 = 4.0;

/// 쪽을 어떻게 늘어놓을지.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Layout {
    /// 이어서 — 위아래로 쭉
    #[default]
    Continuous,
    /// 한 장씩
    Single,
    /// 두 장씩 (책처럼)
    Facing,
}

/// 배율을 어떻게 맞출지.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ZoomMode {
    /// 정해진 배율
    Fixed(f32),
    /// 너비 맞춤
    FitWidth,
    /// 전체 보기
    FitPage,
}

impl Default for ZoomMode {
    fn default() -> Self {
        Self::Fixed(1.0)
    }
}

#[derive(Debug, Clone)]
pub struct ViewState {
    page_count: usize,
    current: usize,
    pub zoom: ZoomMode,
    pub rotation: ViewRotation,
    pub layout: Layout,
    pub show_thumbnails: bool,
    /// 썸네일에서 고른 쪽들 (0부터)
    selected: Vec<usize>,
}

impl ViewState {
    pub fn new(page_count: usize) -> Self {
        Self {
            page_count,
            current: 0,
            zoom: ZoomMode::default(),
            rotation: ViewRotation::default(),
            layout: Layout::default(),
            show_thumbnails: true,
            selected: Vec::new(),
        }
    }

    pub fn page_count(&self) -> usize {
        self.page_count
    }

    /// 쪽수가 바뀌었을 때(지우기·복제·붙이기) 맞춰 준다.
    pub fn set_page_count(&mut self, n: usize) {
        self.page_count = n;
        if n == 0 {
            self.current = 0;
        } else if self.current >= n {
            self.current = n - 1;
        }
        self.selected.retain(|&i| i < n);
    }

    /// 지금 쪽 (0부터)
    pub fn current(&self) -> usize {
        self.current
    }

    /// 사람에게 보여 줄 쪽 번호 (1부터)
    pub fn current_human(&self) -> usize {
        self.current + 1
    }

    /// 쪽으로 간다 (0부터). 범위를 넘으면 가장 가까운 쪽으로.
    pub fn go_to(&mut self, index: usize) {
        if self.page_count == 0 {
            self.current = 0;
            return;
        }
        self.current = index.min(self.page_count - 1);
    }

    /// 사람이 입력한 번호(1부터)로 간다. 잘못된 입력이면 `false`.
    pub fn go_to_human(&mut self, text: &str) -> bool {
        match text.trim().parse::<usize>() {
            Ok(n) if n >= 1 && n <= self.page_count => {
                self.current = n - 1;
                true
            }
            _ => false,
        }
    }

    pub fn next_page(&mut self) {
        let step = if self.layout == Layout::Facing { 2 } else { 1 };
        self.go_to(self.current.saturating_add(step));
    }

    pub fn prev_page(&mut self) {
        let step = if self.layout == Layout::Facing { 2 } else { 1 };
        self.current = self.current.saturating_sub(step);
    }

    pub fn first_page(&mut self) {
        self.current = 0;
    }

    pub fn last_page(&mut self) {
        self.current = self.page_count.saturating_sub(1);
    }

    pub fn is_first(&self) -> bool {
        self.current == 0
    }

    pub fn is_last(&self) -> bool {
        self.page_count == 0 || self.current + 1 >= self.page_count
    }

    // ── 배율 ──────────────────────────────────────────────────

    /// 지금 배율값. 맞춤 모드일 때는 주어진 여백 크기로 계산한다.
    pub fn effective_zoom(&self, page: (f32, f32), avail: (f32, f32)) -> f32 {
        let (pw, ph) = if self.rotation.swaps_axes() { (page.1, page.0) } else { page };
        let z = match self.zoom {
            ZoomMode::Fixed(z) => z,
            ZoomMode::FitWidth if pw > 0.0 => avail.0 / pw,
            ZoomMode::FitPage if pw > 0.0 && ph > 0.0 => (avail.0 / pw).min(avail.1 / ph),
            _ => 1.0,
        };
        z.clamp(MIN_ZOOM, MAX_ZOOM)
    }

    /// 다음 단계로 확대. 단계 사이 값이면 바로 위 단계로 간다.
    pub fn zoom_in(&mut self, current_value: f32) {
        let next = ZOOM_STEPS
            .iter()
            .copied()
            .find(|&z| z > current_value + 0.001)
            .unwrap_or(MAX_ZOOM);
        self.zoom = ZoomMode::Fixed(next);
    }

    pub fn zoom_out(&mut self, current_value: f32) {
        let prev = ZOOM_STEPS
            .iter()
            .copied()
            .rev()
            .find(|&z| z < current_value - 0.001)
            .unwrap_or(MIN_ZOOM);
        self.zoom = ZoomMode::Fixed(prev);
    }

    pub fn zoom_reset(&mut self) {
        self.zoom = ZoomMode::Fixed(1.0);
    }

    // ── 고르기 (썸네일) ───────────────────────────────────────

    pub fn selected(&self) -> &[usize] {
        &self.selected
    }

    pub fn is_selected(&self, index: usize) -> bool {
        self.selected.contains(&index)
    }

    pub fn select_only(&mut self, index: usize) {
        self.selected.clear();
        if index < self.page_count {
            self.selected.push(index);
        }
    }

    /// Ctrl+클릭 — 골랐다 풀었다 한다.
    pub fn toggle_select(&mut self, index: usize) {
        if index >= self.page_count {
            return;
        }
        match self.selected.iter().position(|&i| i == index) {
            Some(p) => {
                self.selected.remove(p);
            }
            None => self.selected.push(index),
        }
    }

    /// Shift+클릭 — 지금 쪽부터 거기까지.
    pub fn select_range_to(&mut self, index: usize) {
        if self.page_count == 0 {
            return;
        }
        let index = index.min(self.page_count - 1);
        let (a, b) = if self.current <= index { (self.current, index) } else { (index, self.current) };
        self.selected = (a..=b).collect();
    }

    pub fn select_all(&mut self) {
        self.selected = (0..self.page_count).collect();
    }

    pub fn clear_selection(&mut self) {
        self.selected.clear();
    }

    /// 조작 대상 — 고른 것이 있으면 그것, 없으면 지금 쪽.
    pub fn target_pages(&self) -> Vec<usize> {
        if self.selected.is_empty() {
            if self.page_count == 0 {
                Vec::new()
            } else {
                vec![self.current]
            }
        } else {
            let mut v = self.selected.clone();
            v.sort_unstable();
            v
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 쪽_이동이_범위를_넘지_않는다() {
        let mut v = ViewState::new(3);
        assert_eq!(v.current(), 0);
        assert!(v.is_first());

        v.next_page();
        assert_eq!(v.current(), 1);
        v.next_page();
        assert_eq!(v.current(), 2);
        assert!(v.is_last());
        v.next_page(); // 더 가도 끝에 머문다
        assert_eq!(v.current(), 2);

        v.prev_page();
        assert_eq!(v.current(), 1);
        v.prev_page();
        v.prev_page(); // 더 가도 처음에 머문다
        assert_eq!(v.current(), 0);
    }

    #[test]
    fn 두_장씩_보기는_두_쪽씩_넘어간다() {
        let mut v = ViewState::new(6);
        v.layout = Layout::Facing;
        v.next_page();
        assert_eq!(v.current(), 2);
        v.next_page();
        assert_eq!(v.current(), 4);
        v.prev_page();
        assert_eq!(v.current(), 2);
    }

    #[test]
    fn 쪽_번호를_입력해_간다() {
        let mut v = ViewState::new(10);
        assert!(v.go_to_human("7"));
        assert_eq!(v.current(), 6);
        assert_eq!(v.current_human(), 7);

        // 공백은 괜찮다
        assert!(v.go_to_human("  3 "));
        assert_eq!(v.current(), 2);

        // 범위 밖·엉뚱한 입력은 거절하고 자리를 지킨다
        for bad in ["0", "11", "-1", "abc", "", "3.5"] {
            assert!(!v.go_to_human(bad), "{bad:?} 를 받아들였다");
        }
        assert_eq!(v.current(), 2, "잘못된 입력에 쪽이 움직였다");
    }

    #[test]
    fn 빈_문서에서도_멈추지_않는다() {
        let mut v = ViewState::new(0);
        v.next_page();
        v.prev_page();
        v.last_page();
        v.go_to(5);
        assert_eq!(v.current(), 0);
        assert!(v.is_last());
        assert!(v.target_pages().is_empty());
    }

    #[test]
    fn 쪽수가_줄면_현재_쪽도_따라온다() {
        let mut v = ViewState::new(10);
        v.go_to(9);
        v.select_all();
        v.set_page_count(3);
        assert_eq!(v.current(), 2, "없는 쪽에 머물러 있다");
        assert_eq!(v.selected(), &[0, 1, 2], "없는 쪽이 골라진 채 남았다");
    }

    #[test]
    fn 확대_축소는_정해진_단계를_따른다() {
        let mut v = ViewState::new(1);
        v.zoom_in(1.0);
        assert_eq!(v.zoom, ZoomMode::Fixed(1.25));
        v.zoom_in(1.25);
        assert_eq!(v.zoom, ZoomMode::Fixed(1.5));
        v.zoom_out(1.5);
        assert_eq!(v.zoom, ZoomMode::Fixed(1.25));

        // 단계 사이 값에서도 위/아래 단계로 간다
        v.zoom_in(1.1);
        assert_eq!(v.zoom, ZoomMode::Fixed(1.25));
        v.zoom_out(1.1);
        assert_eq!(v.zoom, ZoomMode::Fixed(1.0));
    }

    #[test]
    fn 확대는_상한과_하한에서_멈춘다() {
        let mut v = ViewState::new(1);
        v.zoom_in(99.0);
        assert_eq!(v.zoom, ZoomMode::Fixed(MAX_ZOOM));
        v.zoom_out(0.01);
        assert_eq!(v.zoom, ZoomMode::Fixed(MIN_ZOOM));
    }

    #[test]
    fn 너비_맞춤은_여백에_맞춘다() {
        let mut v = ViewState::new(1);
        v.zoom = ZoomMode::FitWidth;
        // A4(595×842)를 폭 1190 에 맞추면 2배
        assert!((v.effective_zoom((595.0, 842.0), (1190.0, 500.0)) - 2.0).abs() < 0.01);
    }

    #[test]
    fn 전체_보기는_가로세로_중_작은_쪽에_맞춘다() {
        let mut v = ViewState::new(1);
        v.zoom = ZoomMode::FitPage;
        // 폭으로는 2배, 높이로는 1배 → 1배
        let z = v.effective_zoom((595.0, 842.0), (1190.0, 842.0));
        assert!((z - 1.0).abs() < 0.01, "{z}");
    }

    #[test]
    fn 돌려_보면_맞춤_계산도_뒤바뀐다() {
        let mut v = ViewState::new(1);
        v.zoom = ZoomMode::FitWidth;
        v.rotation = ViewRotation::Cw90;
        // 90도 돌리면 폭이 842 가 된다 → 842*2 = 1684
        let z = v.effective_zoom((595.0, 842.0), (1684.0, 500.0));
        assert!((z - 2.0).abs() < 0.01, "{z}");
    }

    #[test]
    fn 맞춤_배율도_상한을_넘지_않는다() {
        let mut v = ViewState::new(1);
        v.zoom = ZoomMode::FitWidth;
        let z = v.effective_zoom((10.0, 10.0), (99999.0, 99999.0));
        assert!(z <= MAX_ZOOM, "{z}");
    }

    #[test]
    fn 하나만_고르기() {
        let mut v = ViewState::new(5);
        v.select_only(2);
        assert_eq!(v.selected(), &[2]);
        v.select_only(4);
        assert_eq!(v.selected(), &[4], "앞서 고른 것이 남았다");
        v.select_only(99); // 없는 쪽
        assert!(v.selected().is_empty());
    }

    #[test]
    fn 골랐다_풀었다_한다() {
        let mut v = ViewState::new(5);
        v.toggle_select(1);
        v.toggle_select(3);
        assert_eq!(v.selected(), &[1, 3]);
        v.toggle_select(1);
        assert_eq!(v.selected(), &[3]);
        v.toggle_select(99);
        assert_eq!(v.selected(), &[3], "없는 쪽이 골라졌다");
    }

    #[test]
    fn 범위로_고른다() {
        let mut v = ViewState::new(10);
        v.go_to(2);
        v.select_range_to(5);
        assert_eq!(v.selected(), &[2, 3, 4, 5]);

        // 거꾸로 골라도 된다
        v.go_to(5);
        v.select_range_to(2);
        assert_eq!(v.selected(), &[2, 3, 4, 5]);

        // 범위를 넘으면 끝까지
        v.go_to(8);
        v.select_range_to(99);
        assert_eq!(v.selected(), &[8, 9]);
    }

    #[test]
    fn 조작_대상은_고른_것_없으면_지금_쪽이다() {
        let mut v = ViewState::new(5);
        v.go_to(3);
        assert_eq!(v.target_pages(), vec![3]);

        v.toggle_select(4);
        v.toggle_select(0);
        assert_eq!(v.target_pages(), vec![0, 4], "쪽 순서로 정렬되지 않았다");

        v.clear_selection();
        assert_eq!(v.target_pages(), vec![3]);
    }
}
