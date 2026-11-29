//! 윈도우에서 **프로그램이 직접 인쇄한다.**
//!
//! 전에는 운영체제에 "이 PDF 를 인쇄해 줘" 하고 넘겼는데, 그러면 PDF 기본
//! 프로그램이 열렸다. 기본 프로그램이 브라우저 판 iPDF 로 잡혀 있으면
//! 엉뚱하게 그 쪽이 떴다.
//!
//! 이제 프린터를 직접 연다. 윈도우 인쇄 대화상자를 띄워 프린터를 고르게 하고,
//! PDFium 으로 각 쪽을 프린터에 그린다. 다른 프로그램을 거치지 않는다.
//!
//! 이 파일은 윈도우에서만 컴파일된다.

#![cfg(target_os = "windows")]

use crate::{Error, Result};
use std::path::Path;

use pdfium_render::prelude::*;
use windows::core::PCWSTR;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{DeleteDC, GetDeviceCaps, HDC, HORZRES, LOGPIXELSX, LOGPIXELSY, VERTRES};
// 인쇄 작업을 여닫는 함수들은 Gdi 가 아니라 Xps 모듈에 있다
use windows::Win32::Storage::Xps::{EndDoc, EndPage, StartDocW, StartPage, DOCINFOW};
use windows::Win32::UI::Controls::Dialogs::{
    PrintDlgW, PD_ALLPAGES, PD_NOPAGENUMS, PD_NOSELECTION, PD_RETURNDC, PRINTDLGW,
};

/// PDF 를 그릴 때 쓰는 깃발 — 주석(도장·서명)도 함께, 인쇄 품질로.
///
/// pdfium 이 정한 값이다(공개되지 않은 모듈에 있어 그대로 적는다).
/// FPDF_ANNOT = 1, FPDF_PRINTING = 2048.
const RENDER_FLAGS: i32 = 1 | 2048;

/// 윈도우 API 에 넘길 문자열 (UTF-16, 끝에 0)
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 인쇄 결과.
pub enum WinPrintResult {
    /// 프린터로 보냈다 (쪽 수)
    Printed(usize),
    /// 쓰는 사람이 인쇄 창에서 취소했다
    Cancelled,
}

/// 인쇄 대화상자를 띄우고, 고른 프린터에 PDF 를 직접 그린다.
///
/// `pdfium` 은 이미 열려 있는 PDFium 바인딩이다. `pdf` 는 인쇄할 파일
/// (주석을 이미 구워 넣은 사본).
pub fn print_with_dialog(pdfium: &Pdfium, pdf: &Path) -> Result<WinPrintResult> {
    if !pdf.is_file() {
        return Err(Error::Save(format!("인쇄할 파일이 없습니다: {}", pdf.display())));
    }

    // ── 1. 프린터 고르기 ──────────────────────────────────────
    let mut pd = PRINTDLGW {
        lStructSize: std::mem::size_of::<PRINTDLGW>() as u32,
        hwndOwner: HWND(std::ptr::null_mut()),
        // DC 를 돌려받아야 직접 그릴 수 있다. 쪽 범위·선택 인쇄는 아직 없으므로 숨긴다.
        Flags: PD_RETURNDC | PD_ALLPAGES | PD_NOPAGENUMS | PD_NOSELECTION,
        nCopies: 1,
        ..Default::default()
    };

    let ok = unsafe { PrintDlgW(&mut pd) };
    if !ok.as_bool() {
        // 취소했거나 대화상자를 띄우지 못했다. 둘을 가리기 어려우므로 취소로 본다.
        return Ok(WinPrintResult::Cancelled);
    }

    let hdc = pd.hDC;
    if hdc.is_invalid() {
        return Err(Error::Save(
            "프린터를 열지 못했습니다. 프린터가 설치되어 있는지 확인해 주세요.".into(),
        ));
    }

    // 어떤 경로로 끝나든 DC 는 반드시 닫는다
    let result = render_all_pages(pdfium, pdf, hdc, pd.nCopies.max(1) as usize);
    unsafe {
        let _ = DeleteDC(hdc);
    }
    result
}

fn render_all_pages(
    pdfium: &Pdfium,
    pdf: &Path,
    hdc: HDC,
    copies: usize,
) -> Result<WinPrintResult> {
    let bindings = pdfium.bindings();

    // 파일에서 다시 연다 — 핸들을 우리가 쥐어야 프린터에 그릴 수 있다
    let path_str = pdf.to_string_lossy().to_string();
    let doc = bindings.FPDF_LoadDocument(&path_str, None);
    if doc.is_null() {
        return Err(Error::Save("인쇄할 PDF 를 열지 못했습니다.".into()));
    }

    let page_count = bindings.FPDF_GetPageCount(doc);
    if page_count <= 0 {
        bindings.FPDF_CloseDocument(doc);
        return Err(Error::Save("인쇄할 쪽이 없습니다.".into()));
    }

    // ── 프린터가 어떤 자리에 얼마나 찍을 수 있는지 ────────────
    let (dpi_x, dpi_y) = unsafe {
        (GetDeviceCaps(Some(hdc), LOGPIXELSX), GetDeviceCaps(Some(hdc), LOGPIXELSY))
    };
    let (paper_w, paper_h) = unsafe {
        (GetDeviceCaps(Some(hdc), HORZRES), GetDeviceCaps(Some(hdc), VERTRES))
    };
    if dpi_x <= 0 || dpi_y <= 0 || paper_w <= 0 || paper_h <= 0 {
        bindings.FPDF_CloseDocument(doc);
        return Err(Error::Save("프린터의 용지 크기를 알아내지 못했습니다.".into()));
    }

    // ── 인쇄 시작 ─────────────────────────────────────────────
    let title = to_wide(
        pdf.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "iPDF".into())
            .as_str(),
    );
    let docinfo = DOCINFOW {
        cbSize: std::mem::size_of::<DOCINFOW>() as i32,
        lpszDocName: PCWSTR(title.as_ptr()),
        ..Default::default()
    };

    let job = unsafe { StartDocW(hdc, &docinfo) };
    if job <= 0 {
        bindings.FPDF_CloseDocument(doc);
        return Err(Error::Save(
            "인쇄를 시작하지 못했습니다. 프린터 상태를 확인해 주세요.".into(),
        ));
    }

    let mut printed = 0usize;
    let mut failure: Option<String> = None;

    'outer: for _ in 0..copies {
        for i in 0..page_count {
            let page = bindings.FPDF_LoadPage(doc, i);
            if page.is_null() {
                failure = Some(format!("{}쪽을 열지 못했습니다.", i + 1));
                break 'outer;
            }

            // 쪽 크기(pt) → 프린터 픽셀. 용지를 넘으면 비율을 지키며 줄인다.
            let w_pt = bindings.FPDF_GetPageWidthF(page);
            let h_pt = bindings.FPDF_GetPageHeightF(page);
            let w_px = w_pt / 72.0 * dpi_x as f32;
            let h_px = h_pt / 72.0 * dpi_y as f32;
            let scale = (paper_w as f32 / w_px).min(paper_h as f32 / h_px).min(1.0);
            let draw_w = (w_px * scale).round() as i32;
            let draw_h = (h_px * scale).round() as i32;
            // 용지 가운데에 놓는다
            let x = ((paper_w - draw_w) / 2).max(0);
            let y = ((paper_h - draw_h) / 2).max(0);

            if unsafe { StartPage(hdc) } <= 0 {
                bindings.FPDF_ClosePage(page);
                failure = Some(format!("{}쪽을 찍기 시작하지 못했습니다.", i + 1));
                break 'outer;
            }

            bindings.FPDF_RenderPage(hdc, page, x, y, draw_w, draw_h, 0, RENDER_FLAGS);

            let ended = unsafe { EndPage(hdc) };
            bindings.FPDF_ClosePage(page);

            if ended <= 0 {
                failure = Some(format!("{}쪽을 다 찍지 못했습니다.", i + 1));
                break 'outer;
            }
            printed += 1;
        }
    }

    unsafe {
        let _ = EndDoc(hdc);
    }
    bindings.FPDF_CloseDocument(doc);

    match failure {
        Some(msg) => Err(Error::Save(format!(
            "{msg}\n  {printed}쪽까지 보냈습니다. 프린터 용지와 연결을 확인해 주세요."
        ))),
        None => Ok(WinPrintResult::Printed(printed)),
    }
}
