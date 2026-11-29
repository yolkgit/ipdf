//! iPDF — PDF 뷰어·편집기 (Rust 판)
//!
//! 창 하나짜리 네이티브 프로그램이다. PDF 는 이 컴퓨터를 떠나지 않는다.

// 윈도우에서 창과 함께 검은 콘솔이 뜨지 않게 한다 (릴리스 빌드만)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fonts;
mod stamps;
mod tools;
mod view;

use ipdf_core::annot::{self, Annot, Color, FontSource};
use ipdf_core::{pages, print, render, Document};
use stamps::StampLibrary;
use std::collections::HashMap;
use std::path::PathBuf;
use tools::{Drawing, PageMap, Tool, ToolSettings};
use view::{Layout, ViewState, ZoomMode};

fn main() -> eframe::Result {
    let opts = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("iPDF")
            .with_inner_size([1280.0, 860.0])
            .with_min_inner_size([720.0, 520.0])
            .with_drag_and_drop(true),
        ..Default::default()
    };

    // 명령줄로 받은 파일 (탐색기에서 더블클릭하면 이렇게 들어온다)
    let open_path = std::env::args_os().nth(1).map(PathBuf::from).filter(|p| p.is_file());

    eframe::run_native("iPDF", opts, Box::new(move |cc| Ok(Box::new(App::new(cc, open_path)))))
}

/// 렌더링한 쪽을 모아 둔다. 같은 쪽을 같은 배율로 다시 그리지 않는다.
#[derive(PartialEq, Eq, Hash, Clone, Copy)]
struct TexKey {
    page: usize,
    zoom_centi: u32,
    rotation_quarter: u8,
    thumb: bool,
}

#[derive(Default)]
struct Status {
    message: String,
    is_error: bool,
}

impl Status {
    fn info(&mut self, s: impl Into<String>) {
        self.message = s.into();
        self.is_error = false;
    }
    fn error(&mut self, s: impl Into<String>) {
        self.message = s.into();
        self.is_error = true;
    }
}

#[derive(Clone, Copy, PartialEq)]
enum PendingAction {
    Open,
    Quit,
}

/// 글상자를 새로 넣을 때 띄우는 입력창
struct TextEntry {
    page: usize,
    at: (f32, f32),
    content: String,
}

struct App {
    doc: Option<Document>,
    view: ViewState,
    page_sizes: Vec<(f32, f32)>,
    textures: HashMap<TexKey, egui::TextureHandle>,
    page_input: String,
    status: Status,
    font_ok: bool,
    pending_action: Option<PendingAction>,

    // ── 편집 ──────────────────────────────────────────────────
    tool: Tool,
    settings: ToolSettings,
    /// 아직 PDF 에 굽지 않은 표시들. 저장·인쇄할 때 구워 넣는다.
    annots: Vec<Annot>,
    drawing: Option<Drawing>,
    /// 고른 표시 (고르기 도구로 집은 것)
    picked: Option<usize>,
    dragging_annot: bool,
    stamps: StampLibrary,
    stamp_textures: HashMap<usize, egui::TextureHandle>,
    /// 쪽에 찍어 둔 도장 그림. (너비, 높이, 바이트 수)로 같은 그림을 알아본다.
    placed_stamp_textures: HashMap<(u32, u32, usize), egui::TextureHandle>,
    text_entry: Option<TextEntry>,
    /// 글상자에 쓸 글꼴 (한글을 넣으려면 있어야 한다)
    annot_font: FontSource,

    // ── 썸네일 끌어놓기 ──────────────────────────────────────
    thumb_drag_from: Option<usize>,
    thumb_drag_to: Option<usize>,
}

impl App {
    fn new(cc: &eframe::CreationContext<'_>, open: Option<PathBuf>) -> Self {
        let font_ok = fonts::install(&cc.egui_ctx);
        let annot_font = match annot::find_system_korean_font() {
            Some(p) => FontSource::TrueType(p),
            None => FontSource::Builtin,
        };

        let mut stamps = StampLibrary::default();
        stamps.load_remembered();

        let mut app = Self {
            doc: None,
            view: ViewState::new(0),
            page_sizes: Vec::new(),
            textures: HashMap::new(),
            page_input: String::new(),
            status: Status::default(),
            font_ok,
            pending_action: None,
            tool: Tool::default(),
            settings: ToolSettings::default(),
            annots: Vec::new(),
            drawing: None,
            picked: None,
            dragging_annot: false,
            stamps,
            stamp_textures: HashMap::new(),
            placed_stamp_textures: HashMap::new(),
            text_entry: None,
            annot_font,
            thumb_drag_from: None,
            thumb_drag_to: None,
        };

        if !font_ok {
            app.status.error("한글 글꼴을 찾지 못했습니다. IPDF_FONT 로 글꼴 파일을 지정해 주세요.");
        }
        if let Some(p) = open {
            app.open_path(p);
        }
        app
    }

    // ── 파일 ──────────────────────────────────────────────────

    fn open_dialog(&mut self) {
        if let Some(p) = rfd::FileDialog::new()
            .add_filter("PDF 문서", &["pdf"])
            .set_title("PDF 열기")
            .pick_file()
        {
            self.open_path(p);
        }
    }

    fn open_path(&mut self, path: PathBuf) {
        match Document::open(&path, None) {
            Ok(doc) => {
                let n = doc.page_count();
                self.page_sizes = (0..n).map(|i| doc.page_size(i).unwrap_or((595.0, 842.0))).collect();
                self.doc = Some(doc);
                self.view = ViewState::new(n);
                self.textures.clear();
                self.annots.clear();
                self.picked = None;
                self.drawing = None;
                self.page_input.clear();
                let name =
                    path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                self.status.info(format!("{name} — {n}쪽"));
            }
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    /// 저장·인쇄하기 전에 그려 둔 표시를 PDF 안에 구워 넣는다.
    fn bake_annots(&mut self) -> bool {
        if self.annots.is_empty() {
            return true;
        }
        let Some(doc) = self.doc.as_mut() else { return false };
        match annot::flatten(doc, &self.annots, &self.annot_font) {
            Ok(n) => {
                self.annots.clear();
                self.picked = None;
                self.textures.clear();
                if n > 0 {
                    self.status.info(format!("표시 {n}개를 문서에 넣었습니다."));
                }
                true
            }
            Err(e) => {
                self.status.error(format!("{e}"));
                false
            }
        }
    }

    fn save(&mut self) {
        if self.doc.is_none() {
            return;
        }
        if self.doc.as_ref().unwrap().path().is_none() {
            self.save_as();
            return;
        }
        if !self.bake_annots() {
            return;
        }
        match self.doc.as_mut().unwrap().save() {
            Ok(()) => self.status.info("저장했습니다."),
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    fn save_as(&mut self) {
        if self.doc.is_none() {
            return;
        }
        let suggested = self
            .doc
            .as_ref()
            .unwrap()
            .path()
            .and_then(|p| p.file_name())
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "문서.pdf".into());

        let Some(p) = rfd::FileDialog::new()
            .add_filter("PDF 문서", &["pdf"])
            .set_file_name(suggested)
            .set_title("새 이름으로 저장")
            .save_file()
        else {
            return;
        };

        if !self.bake_annots() {
            return;
        }
        match self.doc.as_mut().unwrap().save_as(&p) {
            Ok(()) => self.status.info(format!("{} 로 저장했습니다.", p.display())),
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    fn print_doc(&mut self) {
        let Some(doc) = self.doc.as_ref() else { return };
        // 인쇄는 사본에 굽는다 — 화면의 표시는 그대로 남는다
        match print::print(doc, &self.annots, &self.annot_font) {
            // 어느 길로 처리됐는지 그대로 알려 준다 — 인쇄 창이 안 뜰 때 다음에 뭘 할지 알 수 있다
            Ok(outcome) => {
                let msg = outcome.message();
                match outcome {
                    // 제대로 처리된 경우 — 더 할 일이 없다
                    print::PrintOutcome::PrintedDirectly(_)
                    | print::PrintOutcome::Cancelled
                    | print::PrintOutcome::SentToPrinter => self.status.info(msg),
                    // 사람이 더 해야 할 일이 있다 — 눈에 띄게
                    print::PrintOutcome::OpenedInViewer
                    | print::PrintOutcome::RevealedInFolder(_) => self.status.error(msg),
                }
            }
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    fn is_dirty(&self) -> bool {
        self.doc.as_ref().is_some_and(|d| d.is_dirty()) || !self.annots.is_empty()
    }

    // ── 쪽 조작 ───────────────────────────────────────────────

    fn refresh_after_edit(&mut self) {
        self.textures.clear();
        if let Some(doc) = self.doc.as_ref() {
            let n = doc.page_count();
            self.page_sizes = (0..n).map(|i| doc.page_size(i).unwrap_or((595.0, 842.0))).collect();
            self.view.set_page_count(n);
        }
    }

    fn rotate_pages(&mut self, clockwise: bool) {
        let targets = self.view.target_pages();
        if targets.is_empty() {
            return;
        }
        let Some(doc) = self.doc.as_mut() else { return };
        for &i in &targets {
            if let Err(e) = pages::rotate(doc, i, clockwise) {
                self.status.error(format!("{e}"));
                return;
            }
        }
        self.refresh_after_edit();
        self.status.info(format!("{}쪽을 돌렸습니다.", targets.len()));
    }

    fn delete_pages(&mut self) {
        let targets = self.view.target_pages();
        if targets.is_empty() {
            return;
        }
        let Some(doc) = self.doc.as_mut() else { return };
        match pages::delete(doc, &targets) {
            Ok(n) => {
                // 지워진 쪽에 붙어 있던 표시도 함께 치운다
                self.annots.retain(|a| !targets.contains(&a.page()));
                self.picked = None;
                self.view.clear_selection();
                self.refresh_after_edit();
                self.status.info(format!("{n}쪽을 지웠습니다."));
            }
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    fn duplicate_page(&mut self) {
        let page = self.view.current();
        let Some(doc) = self.doc.as_mut() else { return };
        match pages::duplicate(doc, page) {
            Ok(()) => {
                self.refresh_after_edit();
                self.status.info(format!("{}쪽을 복제했습니다.", page + 1));
            }
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    fn extract_pages(&mut self) {
        let targets = self.view.target_pages();
        if targets.is_empty() {
            return;
        }
        let Some(doc) = self.doc.as_ref() else { return };
        if let Some(p) = rfd::FileDialog::new()
            .add_filter("PDF 문서", &["pdf"])
            .set_file_name("빼낸쪽.pdf")
            .set_title("고른 쪽을 새 PDF 로")
            .save_file()
        {
            match pages::extract_to_file(doc, &targets, &p) {
                Ok(n) => self.status.info(format!("{n}쪽을 빼냈습니다.")),
                Err(e) => self.status.error(format!("{e}")),
            }
        }
    }

    fn merge_file(&mut self) {
        let Some(p) = rfd::FileDialog::new()
            .add_filter("PDF 문서", &["pdf"])
            .set_title("뒤에 붙일 PDF")
            .pick_file()
        else {
            return;
        };
        let Some(doc) = self.doc.as_mut() else { return };
        match pages::append_file(doc, &p, None) {
            Ok(n) => {
                self.refresh_after_edit();
                self.status.info(format!("{n}쪽을 붙였습니다."));
            }
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    /// 썸네일을 끌어 놓아 쪽 순서를 바꾼다.
    fn move_page(&mut self, from: usize, to: usize) {
        if from == to {
            return;
        }
        let n = self.view.page_count();
        let mut order = pages::PageOrder::identity(n);
        // 여러 쪽을 골라 둔 채 끌면 그것들을 함께 옮긴다
        let sel: Vec<usize> = self.view.selected().to_vec();
        if sel.len() > 1 && sel.contains(&from) {
            order.move_pages(&sel, to);
        } else {
            order.move_page(from, to);
        }

        // 표시가 따라갈 수 있게 새 자리를 미리 구해 둔다
        let new_index_of: HashMap<usize, usize> =
            order.as_slice().iter().enumerate().map(|(new, &old)| (old, new)).collect();

        let Some(doc) = self.doc.as_mut() else { return };
        match pages::reorder(doc, order.as_slice()) {
            Ok(()) => {
                for a in self.annots.iter_mut() {
                    if let Some(&new_page) = new_index_of.get(&a.page()) {
                        set_annot_page(a, new_page);
                    }
                }
                self.view.clear_selection();
                self.refresh_after_edit();
                self.status.info("쪽 순서를 바꿨습니다. (저장해야 남습니다)");
            }
            Err(e) => self.status.error(format!("{e}")),
        }
    }

    // ── 표시(주석) ────────────────────────────────────────────

    fn undo_annot(&mut self) {
        if self.annots.pop().is_some() {
            self.picked = None;
            self.status.info("마지막 표시를 되돌렸습니다.");
        } else {
            self.status.info("되돌릴 표시가 없습니다. (이미 저장한 내용은 되돌릴 수 없습니다)");
        }
    }

    fn delete_picked_annot(&mut self) {
        if let Some(i) = self.picked.take() {
            if i < self.annots.len() {
                self.annots.remove(i);
                self.status.info("표시를 지웠습니다.");
            }
        }
    }

    fn add_stamp_from_file(&mut self) {
        if let Some(p) = rfd::FileDialog::new()
            .add_filter("그림", &["png", "jpg", "jpeg", "bmp"])
            .set_title("도장·서명 그림 고르기")
            .pick_file()
        {
            match self.stamps.add_from_file(&p) {
                Ok(()) => {
                    self.stamps.remember();
                    self.stamp_textures.clear();
                    self.tool = Tool::Stamp;
                    self.status.info("도장을 보관함에 넣었습니다. 쪽을 눌러 찍으세요.");
                }
                Err(e) => self.status.error(e),
            }
        }
    }

    fn place_stamp(&mut self, page: usize, at: (f32, f32)) {
        let Some(s) = self.stamps.current() else {
            self.status.error("먼저 '그림 불러오기' 로 도장을 넣어 주세요.");
            return;
        };
        let w = self.settings.stamp_width;
        let h = s.height_for(w);
        // 누른 자리가 도장 가운데가 되게
        self.annots.push(Annot::Stamp {
            page,
            rect: ipdf_core::annot::Rect::new(at.0 - w / 2.0, at.1 - h / 2.0, w, h),
            rotation_deg: self.settings.stamp_rotation,
            image: s.image.clone(),
        });
        self.status.info("도장을 찍었습니다. 저장해야 문서에 남습니다.");
    }

    // ── 렌더링 ────────────────────────────────────────────────

    fn texture(
        &mut self,
        ctx: &egui::Context,
        page: usize,
        zoom: f32,
        thumb: bool,
    ) -> Option<egui::TextureHandle> {
        let key = TexKey {
            page,
            zoom_centi: (zoom * 100.0).round() as u32,
            rotation_quarter: self.view.rotation as u8,
            thumb,
        };
        if let Some(t) = self.textures.get(&key) {
            return Some(t.clone());
        }

        let doc = self.doc.as_ref()?;
        let rendered = if thumb {
            render::render_thumbnail(doc, page, 150)
        } else {
            render::render(
                doc,
                render::RenderRequest {
                    page,
                    scale: zoom,
                    rotation: self.view.rotation,
                    with_annotations: true,
                },
            )
        };

        let r = match rendered {
            Ok(r) => r,
            Err(e) => {
                self.status.error(format!("{e}"));
                return None;
            }
        };

        let image =
            egui::ColorImage::from_rgba_unmultiplied([r.width as usize, r.height as usize], &r.rgba);
        let handle =
            ctx.load_texture(format!("p{page}-{}", key.zoom_centi), image, egui::TextureOptions::LINEAR);
        if self.textures.len() > 48 {
            self.textures.clear();
        }
        self.textures.insert(key, handle.clone());
        Some(handle)
    }

    /// 이 쪽에 찍힌 도장들의 그림을 미리 텍스처로 올려 둔다.
    ///
    /// 그리는 중에는 텍스처를 만들 수 없어서(`&self` 뿐이다) 미리 해 둔다.
    fn prepare_placed_stamps(&mut self, ctx: &egui::Context, page: usize) {
        let keys: Vec<(u32, u32, usize)> = self
            .annots
            .iter()
            .filter_map(|a| match a {
                Annot::Stamp { page: p, image, .. } if *p == page => {
                    Some((image.width(), image.height(), image.as_bytes().len()))
                }
                _ => None,
            })
            .collect();

        for (i, a) in self.annots.iter().enumerate() {
            let Annot::Stamp { page: p, image, .. } = a else { continue };
            if *p != page {
                continue;
            }
            let key = (image.width(), image.height(), image.as_bytes().len());
            if self.placed_stamp_textures.contains_key(&key) {
                continue;
            }
            let rgba = image.to_rgba8();
            let img = egui::ColorImage::from_rgba_unmultiplied(
                [rgba.width() as usize, rgba.height() as usize],
                rgba.as_raw(),
            );
            let h = ctx.load_texture(format!("placed-stamp-{i}"), img, egui::TextureOptions::LINEAR);
            self.placed_stamp_textures.insert(key, h);
        }

        // 지운 도장의 그림은 치운다
        self.placed_stamp_textures.retain(|k, _| {
            keys.contains(k)
                || self.annots.iter().any(|a| match a {
                    Annot::Stamp { image, .. } => {
                        (image.width(), image.height(), image.as_bytes().len()) == *k
                    }
                    _ => false,
                })
        });
    }

    fn stamp_texture(&mut self, ctx: &egui::Context, index: usize) -> Option<egui::TextureHandle> {
        if let Some(t) = self.stamp_textures.get(&index) {
            return Some(t.clone());
        }
        let s = self.stamps.items().get(index)?;
        let rgba = s.image.to_rgba8();
        let image = egui::ColorImage::from_rgba_unmultiplied(
            [rgba.width() as usize, rgba.height() as usize],
            rgba.as_raw(),
        );
        let h = ctx.load_texture(format!("stamp{index}"), image, egui::TextureOptions::LINEAR);
        self.stamp_textures.insert(index, h.clone());
        Some(h)
    }

    // ── 입력 ──────────────────────────────────────────────────

    fn handle_keys(&mut self, ctx: &egui::Context) {
        let modifiers = ctx.input(|i| i.modifiers);

        ctx.input_mut(|i| {
            use egui::Key;

            if i.consume_key(egui::Modifiers::CTRL, Key::O) {
                self.pending_action = Some(PendingAction::Open);
            }
            if i.consume_key(egui::Modifiers::CTRL, Key::S) {
                self.save();
            }
            if i.consume_key(egui::Modifiers::CTRL | egui::Modifiers::SHIFT, Key::S) {
                self.save_as();
            }
            if i.consume_key(egui::Modifiers::CTRL, Key::P) {
                self.print_doc();
            }
            if i.consume_key(egui::Modifiers::CTRL, Key::Z) {
                self.undo_annot();
            }
            if i.consume_key(egui::Modifiers::CTRL, Key::A) {
                self.view.select_all();
            }
            if i.consume_key(egui::Modifiers::CTRL, Key::Num0) {
                self.view.zoom_reset();
            }

            if self.doc.is_none() || self.text_entry.is_some() {
                return;
            }

            if i.consume_key(egui::Modifiers::NONE, Key::Delete) {
                self.delete_picked_annot();
            }
            if i.consume_key(egui::Modifiers::NONE, Key::PageDown) {
                self.view.next_page();
            }
            if i.consume_key(egui::Modifiers::NONE, Key::PageUp) {
                self.view.prev_page();
            }
            if i.consume_key(egui::Modifiers::NONE, Key::Home) {
                self.view.first_page();
            }
            if i.consume_key(egui::Modifiers::NONE, Key::End) {
                self.view.last_page();
            }
            if i.consume_key(egui::Modifiers::NONE, Key::Escape) {
                self.view.clear_selection();
                self.picked = None;
                self.drawing = None;
            }
        });

        let scroll = ctx.input(|i| i.smooth_scroll_delta.y);
        if modifiers.ctrl && scroll.abs() > 0.5 {
            let cur = self.current_zoom_value(ctx);
            if scroll > 0.0 {
                self.view.zoom_in(cur);
            } else {
                self.view.zoom_out(cur);
            }
        }
    }

    fn current_zoom_value(&self, ctx: &egui::Context) -> f32 {
        let page = self.page_sizes.get(self.view.current()).copied().unwrap_or((595.0, 842.0));
        let screen = ctx
            .input(|i| i.raw.screen_rect)
            .map(|r| r.size())
            .unwrap_or(egui::vec2(1280.0, 860.0));
        self.view.effective_zoom(page, (screen.x - 240.0, screen.y - 170.0))
    }

    fn take_dropped_files(&mut self, ctx: &egui::Context) {
        let dropped: Vec<PathBuf> =
            ctx.input(|i| i.raw.dropped_files.iter().map(|f| f.path().to_path_buf()).collect());
        if let Some(p) = dropped
            .into_iter()
            .find(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")))
        {
            self.open_path(p);
        }
    }

    /// 표시를 그리고 고칠 수 있는 상태인지. 돌려 보는 중에는 좌표가 어긋나 막는다.
    fn editing_allowed(&self) -> bool {
        self.view.rotation == render::ViewRotation::None
    }
}

/// 표시가 붙어 있는 쪽 번호를 바꾼다 (쪽 순서가 바뀌었을 때).
fn set_annot_page(a: &mut Annot, page: usize) {
    match a {
        Annot::Stamp { page: p, .. }
        | Annot::Text { page: p, .. }
        | Annot::Ink { page: p, .. }
        | Annot::Highlight { page: p, .. }
        | Annot::Rect { page: p, .. } => *p = page,
    }
}

fn to_c32(c: Color) -> egui::Color32 {
    egui::Color32::from_rgba_unmultiplied(c.r, c.g, c.b, c.a)
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        let ctx = &ctx;
        self.take_dropped_files(ctx);
        self.handle_keys(ctx);

        // 창을 닫으려 할 때 — 저장하지 않은 내용이 있으면 먼저 묻는다
        if ctx.input(|i| i.viewport().close_requested())
            && self.is_dirty()
            && self.pending_action.is_none()
        {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            self.pending_action = Some(PendingAction::Quit);
        }

        if let Some(action) = self.pending_action {
            if self.is_dirty() {
                self.confirm_discard(ctx, action);
            } else {
                self.pending_action = None;
                match action {
                    PendingAction::Open => self.open_dialog(),
                    PendingAction::Quit => ctx.send_viewport_cmd(egui::ViewportCommand::Close),
                }
            }
        }

        self.top_bar(ui);
        if self.doc.is_some() {
            self.tool_bar(ui);
        }
        self.bottom_bar(ui);
        if self.view.show_thumbnails && self.doc.is_some() {
            self.thumbnail_panel(ui);
        }
        self.center(ui);

        if self.text_entry.is_some() {
            self.text_entry_window(ctx);
        }
    }
}

impl App {
    fn top_bar(&mut self, ui: &mut egui::Ui) {
        egui::Panel::top("top").show(ui, |ui| {
            ui.horizontal_wrapped(|ui| {
                if ui.button("열기").on_hover_text("Ctrl+O").clicked() {
                    self.pending_action = Some(PendingAction::Open);
                }

                let has_doc = self.doc.is_some();
                ui.add_enabled_ui(has_doc, |ui| {
                    let dirty = self.is_dirty();
                    if ui
                        .button(if dirty { "저장 *" } else { "저장" })
                        .on_hover_text("Ctrl+S — 그려 둔 표시도 함께 넣습니다")
                        .clicked()
                    {
                        self.save();
                    }
                    if ui.button("새 이름으로").on_hover_text("Ctrl+Shift+S").clicked() {
                        self.save_as();
                    }
                    if ui
                        .button("인쇄")
                        .on_hover_text("Ctrl+P — 표시를 넣은 사본을 인쇄합니다 (원본은 그대로)")
                        .clicked()
                    {
                        self.print_doc();
                    }

                    ui.separator();

                    if ui.button("왼쪽 회전").clicked() {
                        self.rotate_pages(false);
                    }
                    if ui.button("오른쪽 회전").clicked() {
                        self.rotate_pages(true);
                    }
                    if ui.button("복제").clicked() {
                        self.duplicate_page();
                    }
                    if ui.button("쪽 지우기").clicked() {
                        self.delete_pages();
                    }

                    ui.separator();

                    if ui.button("빼내기").clicked() {
                        self.extract_pages();
                    }
                    if ui.button("붙이기").clicked() {
                        self.merge_file();
                    }
                });

                ui.separator();
                ui.checkbox(&mut self.view.show_thumbnails, "쪽 목록");
            });
        });
    }

    /// 편집 도구 줄
    fn tool_bar(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let ctx = &ctx;
        egui::Panel::top("tools").show(ui, |ui| {
            if !self.editing_allowed() {
                ui.horizontal(|ui| {
                    ui.colored_label(
                        egui::Color32::from_rgb(240, 160, 64),
                        "화면을 돌려 보는 중에는 표시를 그릴 수 없습니다.",
                    );
                    if ui.button("똑바로 되돌리기").clicked() {
                        self.view.rotation = render::ViewRotation::None;
                        self.textures.clear();
                    }
                });
                return;
            }

            ui.horizontal_wrapped(|ui| {
                for t in
                    [Tool::Select, Tool::Pen, Tool::Highlight, Tool::Text, Tool::Rect, Tool::Stamp]
                {
                    ui.selectable_value(&mut self.tool, t, t.label());
                }

                ui.separator();

                match self.tool {
                    Tool::Pen => {
                        ui.label("굵기");
                        ui.add(
                            egui::Slider::new(&mut self.settings.pen_width, 0.5..=12.0)
                                .show_value(false),
                        );
                        color_picker(ui, &mut self.settings.pen_color, "색");
                    }
                    Tool::Highlight => {
                        color_picker(ui, &mut self.settings.highlight_color, "색");
                        ui.weak("반투명으로 칠해집니다");
                    }
                    Tool::Text => {
                        ui.label("크기");
                        ui.add(
                            egui::Slider::new(&mut self.settings.text_size, 6.0..=48.0)
                                .show_value(true),
                        );
                        color_picker(ui, &mut self.settings.text_color, "색");
                        if matches!(self.annot_font, FontSource::Builtin) {
                            ui.colored_label(
                                egui::Color32::from_rgb(240, 160, 64),
                                "글꼴이 없어 한글은 넣을 수 없습니다",
                            );
                        }
                    }
                    Tool::Rect => {
                        ui.label("선 굵기");
                        ui.add(
                            egui::Slider::new(&mut self.settings.rect_width, 0.5..=10.0)
                                .show_value(false),
                        );
                        color_picker(ui, &mut self.settings.rect_stroke, "색");
                        ui.checkbox(&mut self.settings.rect_filled, "안 채우기");
                    }
                    Tool::Stamp => {
                        if self.stamps.is_empty() {
                            ui.weak("보관함이 비었습니다.");
                        } else {
                            let cur = self.stamps.current_index().unwrap_or(0);
                            let name =
                                self.stamps.items().get(cur).map(|s| s.name.clone()).unwrap_or_default();
                            egui::ComboBox::from_id_salt("stamp-pick")
                                .selected_text(name)
                                .show_ui(ui, |ui| {
                                    let names: Vec<(usize, String)> = self
                                        .stamps
                                        .items()
                                        .iter()
                                        .enumerate()
                                        .map(|(i, s)| (i, s.name.clone()))
                                        .collect();
                                    for (i, n) in names {
                                        if ui.selectable_label(cur == i, n).clicked() {
                                            self.stamps.select(i);
                                        }
                                    }
                                });
                            if let Some(tex) = self.stamp_texture(ctx, cur) {
                                let s = tex.size_vec2();
                                let k = 26.0 / s.y.max(1.0);
                                ui.add(egui::Image::new(&tex).fit_to_exact_size(s * k));
                            }
                            ui.label("너비");
                            ui.add(
                                egui::Slider::new(&mut self.settings.stamp_width, 20.0..=400.0)
                                    .show_value(true),
                            );
                            ui.label("기울기");
                            ui.add(
                                egui::Slider::new(&mut self.settings.stamp_rotation, -180.0..=180.0)
                                    .show_value(true),
                            );
                            let mut new_name = self
                                .stamps
                                .items()
                                .get(cur)
                                .map(|s| s.name.clone())
                                .unwrap_or_default();
                            if ui
                                .add(
                                    egui::TextEdit::singleline(&mut new_name)
                                        .desired_width(90.0)
                                        .hint_text("이름"),
                                )
                                .changed()
                            {
                                self.stamps.rename(cur, new_name);
                                self.stamps.remember();
                            }
                            if ui.button("보관함에서 빼기").clicked() {
                                self.stamps.remove(cur);
                                self.stamps.remember();
                                self.stamp_textures.clear();
                            }
                        }
                        if ui.button("그림 불러오기").clicked() {
                            self.add_stamp_from_file();
                        }
                    }
                    Tool::Select => {
                        ui.weak("표시를 눌러 고르고 끌어 옮깁니다. Delete 로 지웁니다.");
                    }
                }

                if self.tool.is_drag_tool() {
                    ui.separator();
                    ui.weak("쪽 위에서 끌어 그립니다");
                }

                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui
                        .add_enabled(!self.annots.is_empty(), egui::Button::new("되돌리기"))
                        .on_hover_text("Ctrl+Z")
                        .clicked()
                    {
                        self.undo_annot();
                    }
                    if !self.annots.is_empty() {
                        ui.label(format!("넣지 않은 표시 {}개", self.annots.len()));
                    }
                });
            });
        });
    }

    fn bottom_bar(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let ctx = &ctx;
        egui::Panel::bottom("bottom").show(ui, |ui| {
            ui.horizontal_wrapped(|ui| {
                let has_doc = self.doc.is_some();
                ui.add_enabled_ui(has_doc, |ui| {
                    if ui.add_enabled(!self.view.is_first(), egui::Button::new("‹")).clicked() {
                        self.view.prev_page();
                    }

                    let hint = self.view.current_human().to_string();
                    let resp = ui.add(
                        egui::TextEdit::singleline(&mut self.page_input)
                            .hint_text(&hint)
                            .desired_width(44.0),
                    );
                    if resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
                        if !self.view.go_to_human(&self.page_input) {
                            self.status.error(format!(
                                "1 ~ {} 사이의 번호를 적어 주세요.",
                                self.view.page_count()
                            ));
                        }
                        self.page_input.clear();
                    }
                    ui.label(format!("/ {}", self.view.page_count()));

                    if ui.add_enabled(!self.view.is_last(), egui::Button::new("›")).clicked() {
                        self.view.next_page();
                    }

                    ui.separator();

                    if ui.button("－축소").clicked() {
                        let z = self.current_zoom_value(ctx);
                        self.view.zoom_out(z);
                    }
                    let zoom_label = match self.view.zoom {
                        ZoomMode::FitWidth => "너비 맞춤".to_string(),
                        ZoomMode::FitPage => "전체 보기".to_string(),
                        ZoomMode::Fixed(z) => format!("{:.0}%", z * 100.0),
                    };
                    egui::ComboBox::from_id_salt("zoom")
                        .selected_text(zoom_label)
                        .width(96.0)
                        .show_ui(ui, |ui| {
                            ui.selectable_value(&mut self.view.zoom, ZoomMode::FitWidth, "너비 맞춤");
                            ui.selectable_value(&mut self.view.zoom, ZoomMode::FitPage, "전체 보기");
                            for &z in view::ZOOM_STEPS {
                                ui.selectable_value(
                                    &mut self.view.zoom,
                                    ZoomMode::Fixed(z),
                                    format!("{:.0}%", z * 100.0),
                                );
                            }
                        });
                    if ui.button("＋확대").clicked() {
                        let z = self.current_zoom_value(ctx);
                        self.view.zoom_in(z);
                    }

                    ui.separator();
                    ui.selectable_value(&mut self.view.layout, Layout::Continuous, "이어서");
                    ui.selectable_value(&mut self.view.layout, Layout::Single, "한 장씩");
                    ui.selectable_value(&mut self.view.layout, Layout::Facing, "두 장씩");

                    if ui
                        .button("화면 돌리기")
                        .on_hover_text("화면만 돌려 봅니다 (원본은 그대로)")
                        .clicked()
                    {
                        self.view.rotation = self.view.rotation.next_cw();
                        self.textures.clear();
                    }
                });

                if !self.status.message.is_empty() {
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let color = if self.status.is_error {
                            egui::Color32::from_rgb(240, 64, 96)
                        } else {
                            ui.visuals().weak_text_color()
                        };
                        ui.colored_label(color, &self.status.message);
                    });
                }
            });
        });
    }

    fn thumbnail_panel(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let ctx = &ctx;
        let mut drop_target: Option<(usize, usize)> = None;

        egui::Panel::left("thumbs").default_size(176.0).show(ui, |ui| {
            let count = self.view.page_count();
            ui.horizontal(|ui| {
                ui.label(format!("{count}쪽"));
                if !self.view.selected().is_empty() {
                    ui.label(format!("· {}개 고름", self.view.selected().len()));
                }
            });
            ui.weak("끌어서 순서를 바꿉니다");
            ui.separator();

            egui::ScrollArea::vertical().show(ui, |ui| {
                for i in 0..count {
                    let selected = self.view.is_selected(i);
                    let current = self.view.current() == i;
                    let drag_src = self.thumb_drag_from == Some(i);
                    let drop_here = self.thumb_drag_to == Some(i) && !drag_src;

                    // 놓을 자리 표시
                    if drop_here {
                        let (rect, _) = ui.allocate_exact_size(
                            egui::vec2(ui.available_width(), 3.0),
                            egui::Sense::hover(),
                        );
                        ui.painter().rect_filled(rect, 1.0, ui.visuals().selection.bg_fill);
                    }

                    let frame = egui::Frame::new().inner_margin(4.0).fill(if selected {
                        ui.visuals().selection.bg_fill
                    } else if current {
                        ui.visuals().faint_bg_color
                    } else {
                        egui::Color32::TRANSPARENT
                    });

                    let inner = frame.show(ui, |ui| {
                        ui.vertical_centered(|ui| {
                            if let Some(tex) = self.texture(ctx, i, 1.0, true) {
                                let size = tex.size_vec2();
                                let k = 136.0 / size.x.max(size.y).max(1.0);
                                let mut img = egui::Image::new(&tex).fit_to_exact_size(size * k);
                                if drag_src {
                                    img = img.tint(egui::Color32::from_white_alpha(120));
                                }
                                ui.add(img);
                            } else {
                                ui.label("…");
                            }
                            ui.label(format!("{}", i + 1));
                        });
                    });

                    let resp = inner.response.interact(egui::Sense::click_and_drag());

                    if resp.drag_started() {
                        self.thumb_drag_from = Some(i);
                    }
                    if self.thumb_drag_from.is_some() && resp.hovered() {
                        self.thumb_drag_to = Some(i);
                    }
                    if resp.drag_stopped() {
                        if let (Some(from), Some(to)) = (self.thumb_drag_from, self.thumb_drag_to) {
                            if from != to {
                                drop_target = Some((from, to));
                            }
                        }
                        self.thumb_drag_from = None;
                        self.thumb_drag_to = None;
                    }

                    if resp.clicked() {
                        let m = ui.input(|inp| inp.modifiers);
                        if m.ctrl || m.command {
                            self.view.toggle_select(i);
                        } else if m.shift {
                            self.view.select_range_to(i);
                        } else {
                            self.view.select_only(i);
                            self.view.go_to(i);
                        }
                    }
                }
            });
        });

        // 목록을 다 그린 뒤에 실제로 옮긴다
        if let Some((from, to)) = drop_target {
            self.move_page(from, to);
        }
    }

    fn center(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let ctx = &ctx;
        egui::CentralPanel::default().show(ui, |ui| {
            if self.doc.is_none() {
                ui.centered_and_justified(|ui| {
                    ui.vertical_centered(|ui| {
                        ui.add_space(40.0);
                        ui.heading("PDF 를 열어 주세요");
                        ui.add_space(8.0);
                        ui.label("창으로 끌어다 놓거나, 위의 '열기' 를 누르세요.");
                        ui.add_space(4.0);
                        ui.weak("PDF 는 이 컴퓨터를 떠나지 않습니다.");
                        if !self.font_ok {
                            ui.add_space(16.0);
                            ui.colored_label(
                                egui::Color32::from_rgb(240, 160, 64),
                                "한글 글꼴을 찾지 못했습니다 — 글자가 네모로 보입니다.",
                            );
                            ui.weak("환경변수 IPDF_FONT 에 글꼴 파일 경로를 넣어 주세요.");
                        }
                    });
                });
                return;
            }

            let avail = ui.available_size();
            let zoom = {
                let page = self.page_sizes.get(self.view.current()).copied().unwrap_or((595.0, 842.0));
                self.view.effective_zoom(page, (avail.x - 24.0, avail.y - 24.0))
            };

            egui::ScrollArea::both().auto_shrink([false, false]).show(ui, |ui| {
                match self.view.layout {
                    Layout::Continuous => {
                        for i in 0..self.view.page_count() {
                            self.draw_page(ctx, ui, i, zoom);
                            ui.add_space(12.0);
                        }
                    }
                    Layout::Single => {
                        let i = self.view.current();
                        self.draw_page(ctx, ui, i, zoom);
                    }
                    Layout::Facing => {
                        let i = self.view.current();
                        ui.horizontal(|ui| {
                            self.draw_page(ctx, ui, i, zoom);
                            if i + 1 < self.view.page_count() {
                                ui.add_space(8.0);
                                self.draw_page(ctx, ui, i + 1, zoom);
                            }
                        });
                    }
                }
            });
        });
    }

    fn draw_page(&mut self, ctx: &egui::Context, ui: &mut egui::Ui, page: usize, zoom: f32) {
        let ppp = ctx.pixels_per_point();
        let Some(tex) = self.texture(ctx, page, zoom * ppp, false) else {
            ui.label(format!("{}쪽을 그리지 못했습니다.", page + 1));
            return;
        };
        let logical = tex.size_vec2() / ppp;
        self.prepare_placed_stamps(ctx, page);

        ui.vertical_centered(|ui| {
            let resp = ui.add(
                egui::Image::new(&tex)
                    .fit_to_exact_size(logical)
                    .sense(egui::Sense::click_and_drag()),
            );
            let rect = resp.rect;

            let page_size = self.page_sizes.get(page).copied().unwrap_or((595.0, 842.0));
            let map = PageMap {
                origin: (rect.min.x, rect.min.y),
                zoom: if page_size.0 > 0.0 { rect.width() / page_size.0 } else { zoom },
                page_size,
            };

            if self.editing_allowed() {
                self.handle_page_input(ui, page, &resp, map);
            }
            self.paint_annots(ui, page, map);
        });
    }

    /// 쪽 위에서의 마우스 다루기
    fn handle_page_input(
        &mut self,
        ui: &mut egui::Ui,
        page: usize,
        resp: &egui::Response,
        map: PageMap,
    ) {
        let pointer = ui.input(|i| i.pointer.interact_pos());

        if resp.drag_started() || resp.clicked() {
            if let Some(p) = pointer {
                let pdf = map.to_pdf_clamped((p.x, p.y));
                match self.tool {
                    Tool::Select => {
                        self.picked = tools::hit_test(&self.annots, page, pdf);
                        self.dragging_annot = self.picked.is_some();
                        self.view.go_to(page);
                    }
                    Tool::Pen => self.drawing = Some(Drawing::Ink { page, points: vec![pdf] }),
                    Tool::Highlight | Tool::Rect => {
                        self.drawing = Some(Drawing::Box { page, start: pdf, now: pdf })
                    }
                    Tool::Text => {
                        // 쪽 밖을 누르면 무시한다 — 가장자리에 밀어 넣으면 더 헷갈린다
                        if resp.clicked() && map.to_pdf((p.x, p.y)).is_some() {
                            self.text_entry =
                                Some(TextEntry { page, at: pdf, content: String::new() });
                        }
                    }
                    Tool::Stamp => {
                        if resp.clicked() && map.to_pdf((p.x, p.y)).is_some() {
                            self.place_stamp(page, pdf);
                        }
                    }
                }
            }
        }

        if resp.dragged() {
            if let Some(p) = pointer {
                let pdf = map.to_pdf_clamped((p.x, p.y));
                match (&mut self.drawing, self.tool) {
                    (Some(Drawing::Ink { points, .. }), Tool::Pen) => points.push(pdf),
                    (Some(Drawing::Box { now, .. }), Tool::Highlight | Tool::Rect) => *now = pdf,
                    _ => {
                        if self.tool == Tool::Select && self.dragging_annot {
                            if let Some(i) = self.picked {
                                let d = resp.drag_delta();
                                if let Some(a) = self.annots.get_mut(i) {
                                    a.translate(d.x / map.zoom, d.y / map.zoom);
                                }
                            }
                        }
                    }
                }
            }
        }

        if resp.drag_stopped() {
            self.dragging_annot = false;
            if let Some(d) = self.drawing.take() {
                let d = match d {
                    Drawing::Ink { page, points } => {
                        Drawing::Ink { page, points: tools::thin_points(&points, 1.5) }
                    }
                    other => other,
                };
                if let Some(a) = tools::finish(&d, self.tool, &self.settings) {
                    self.annots.push(a);
                }
            }
        }
    }

    /// 아직 굽지 않은 표시를 화면에 미리 그린다.
    fn paint_annots(&self, ui: &egui::Ui, page: usize, map: PageMap) {
        let painter = ui.painter();

        let draw = |a: &Annot, picked: bool| {
            match a {
                Annot::Highlight { rect, color, .. } => {
                    let (x, y) = map.to_screen((rect.x, rect.y));
                    let r = egui::Rect::from_min_size(
                        egui::pos2(x, y),
                        egui::vec2(map.len_to_screen(rect.w), map.len_to_screen(rect.h)),
                    );
                    painter.rect_filled(r, 0.0, to_c32(*color));
                }
                Annot::Rect { rect, stroke, stroke_width, fill, .. } => {
                    let (x, y) = map.to_screen((rect.x, rect.y));
                    let r = egui::Rect::from_min_size(
                        egui::pos2(x, y),
                        egui::vec2(map.len_to_screen(rect.w), map.len_to_screen(rect.h)),
                    );
                    if let Some(f) = fill {
                        painter.rect_filled(r, 0.0, to_c32(*f));
                    }
                    if let Some(s) = stroke {
                        painter.rect_stroke(
                            r,
                            0.0,
                            egui::Stroke::new(map.len_to_screen(*stroke_width), to_c32(*s)),
                            egui::StrokeKind::Middle,
                        );
                    }
                }
                Annot::Ink { points, width, color, .. } => {
                    let pts: Vec<egui::Pos2> = points
                        .iter()
                        .map(|&(x, y)| {
                            let (sx, sy) = map.to_screen((x, y));
                            egui::pos2(sx, sy)
                        })
                        .collect();
                    if pts.len() >= 2 {
                        painter.add(egui::Shape::line(
                            pts,
                            egui::Stroke::new(map.len_to_screen(*width), to_c32(*color)),
                        ));
                    }
                }
                Annot::Text { x, y, size, color, content, .. } => {
                    let (sx, sy) = map.to_screen((*x, *y));
                    painter.text(
                        egui::pos2(sx, sy),
                        egui::Align2::LEFT_TOP,
                        content,
                        egui::FontId::proportional(map.len_to_screen(*size)),
                        to_c32(*color),
                    );
                }
                Annot::Stamp { rect, image, rotation_deg, .. } => {
                    let (x, y) = map.to_screen((rect.x, rect.y));
                    let r = egui::Rect::from_min_size(
                        egui::pos2(x, y),
                        egui::vec2(map.len_to_screen(rect.w), map.len_to_screen(rect.h)),
                    );
                    let key = (image.width(), image.height(), image.as_bytes().len());
                    match self.placed_stamp_textures.get(&key) {
                        Some(tex) => {
                            // 찍은 그대로 보여 준다 — 저장하기 전에도 어떻게 들어갈지 보인다
                            let mut mesh = egui::Mesh::with_texture(tex.id());
                            mesh.add_rect_with_uv(
                                r,
                                egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
                                egui::Color32::WHITE,
                            );
                            if rotation_deg.abs() > 0.01 {
                                // 화면에서도 같은 각도로 기울여 보여 준다
                                mesh.rotate(
                                    egui::emath::Rot2::from_angle(rotation_deg.to_radians()),
                                    r.center(),
                                );
                            }
                            painter.add(egui::Shape::mesh(mesh));
                        }
                        None => {
                            // 그림을 아직 못 올렸으면 자리만 알린다
                            painter.rect_filled(
                                r,
                                2.0,
                                egui::Color32::from_rgba_unmultiplied(60, 140, 240, 40),
                            );
                        }
                    }
                }
            }

            if picked {
                let b = a.bounds();
                let (x, y) = map.to_screen((b.x, b.y));
                let r = egui::Rect::from_min_size(
                    egui::pos2(x, y),
                    egui::vec2(map.len_to_screen(b.w), map.len_to_screen(b.h)),
                )
                .expand(3.0);
                painter.rect_stroke(
                    r,
                    2.0,
                    egui::Stroke::new(1.5, egui::Color32::from_rgb(90, 170, 255)),
                    egui::StrokeKind::Outside,
                );
            }
        };

        for (i, a) in self.annots.iter().enumerate() {
            if a.page() == page {
                draw(a, self.picked == Some(i));
            }
        }

        // 지금 끌고 있는 것
        if let Some(d) = &self.drawing {
            if d.page() == page {
                let preview = match d {
                    Drawing::Ink { page, points } => Some(Annot::Ink {
                        page: *page,
                        points: points.clone(),
                        width: self.settings.pen_width,
                        color: self.settings.pen_color,
                    }),
                    Drawing::Box { .. } => tools::finish(d, self.tool, &self.settings),
                };
                if let Some(a) = preview {
                    draw(&a, false);
                }
            }
        }
    }

    fn text_entry_window(&mut self, ctx: &egui::Context) {
        let mut close = false;
        let mut commit = false;

        if let Some(entry) = self.text_entry.as_mut() {
            egui::Modal::new(egui::Id::unique("text-entry")).show(ctx, |ui| {
                ui.set_width(420.0);
                ui.heading("글상자");
                ui.add_space(6.0);
                ui.label(format!("{}쪽에 넣습니다.", entry.page + 1));
                ui.add_space(6.0);
                let resp = ui.add(
                    egui::TextEdit::multiline(&mut entry.content)
                        .desired_rows(3)
                        .desired_width(f32::INFINITY)
                        .hint_text("넣을 글을 적으세요"),
                );
                resp.request_focus();
                ui.add_space(10.0);
                ui.horizontal(|ui| {
                    if ui.button("넣기").clicked() {
                        commit = true;
                    }
                    if ui.button("취소").clicked() {
                        close = true;
                    }
                });
            });
        }

        if commit {
            if let Some(e) = self.text_entry.take() {
                let text = e.content.trim().to_string();
                if !text.is_empty() {
                    self.annots.push(Annot::Text {
                        page: e.page,
                        x: e.at.0,
                        y: e.at.1,
                        size: self.settings.text_size,
                        color: self.settings.text_color,
                        content: text,
                    });
                }
            }
        } else if close {
            self.text_entry = None;
        }
    }

    fn confirm_discard(&mut self, ctx: &egui::Context, action: PendingAction) {
        egui::Modal::new(egui::Id::unique("confirm-discard")).show(ctx, |ui| {
            ui.set_width(380.0);
            ui.heading("저장하지 않은 내용이 있습니다");
            ui.add_space(6.0);
            if !self.annots.is_empty() {
                ui.label(format!("아직 문서에 넣지 않은 표시가 {}개 있습니다.", self.annots.len()));
            }
            ui.label("저장하지 않고 계속하면 고친 내용이 사라집니다.");
            ui.add_space(12.0);
            ui.horizontal(|ui| {
                if ui.button("저장하고 계속").clicked() {
                    self.save();
                    if !self.status.is_error {
                        self.pending_action = None;
                        match action {
                            PendingAction::Open => self.open_dialog(),
                            PendingAction::Quit => {
                                ctx.send_viewport_cmd(egui::ViewportCommand::Close)
                            }
                        }
                    }
                }
                if ui.button("저장하지 않고 계속").clicked() {
                    self.pending_action = None;
                    self.annots.clear();
                    match action {
                        PendingAction::Open => {
                            self.doc = None;
                            self.open_dialog();
                        }
                        PendingAction::Quit => ctx.send_viewport_cmd(egui::ViewportCommand::Close),
                    }
                }
                if ui.button("취소").clicked() {
                    self.pending_action = None;
                }
            });
        });
    }
}

/// 자주 쓰는 색 몇 가지를 고르는 작은 단추들
fn color_picker(ui: &mut egui::Ui, target: &mut Color, label: &str) {
    ui.label(label);
    const PALETTE: &[(&str, Color)] = &[
        ("검정", Color::BLACK),
        ("빨강", Color::RED),
        ("파랑", Color::BLUE),
        ("노랑", Color::HIGHLIGHT),
    ];
    for (name, c) in PALETTE {
        let selected = *target == *c;
        let (rect, resp) = ui.allocate_exact_size(egui::vec2(20.0, 20.0), egui::Sense::click());
        ui.painter().rect_filled(rect, 3.0, to_c32(*c));
        if selected {
            ui.painter().rect_stroke(
                rect.expand(1.5),
                3.0,
                egui::Stroke::new(2.0, ui.visuals().selection.bg_fill),
                egui::StrokeKind::Outside,
            );
        }
        if resp.on_hover_text(*name).clicked() {
            *target = *c;
        }
    }
}
