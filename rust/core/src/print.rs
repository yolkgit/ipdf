//! 인쇄.
//!
//! 주석(도장·서명·펜·형광펜)을 **구워 넣은 사본**을 임시 파일로 만들고,
//! 그 파일을 운영체제의 인쇄 기능에 넘긴다.
//!
//! 이렇게 하는 이유:
//!   - 화면에 보이는 그대로 인쇄된다 (도장·수정 사항이 빠지지 않는다)
//!   - 용지 크기·여백을 PDF 가 그대로 들고 있어 쪽이 잘리지 않는다
//!   - 프린터 드라이버를 직접 다루지 않아도 된다 (운영체제가 한다)
//!
//! 원본 파일은 건드리지 않는다. 임시 사본에만 굽는다.

use crate::annot::{Annot, FontSource};
use crate::{Document, Error, Result};
use std::path::{Path, PathBuf};
use std::process::Command;

/// 인쇄용 사본을 만든다. 만들어진 임시 파일 경로를 돌려준다.
///
/// 부르는 쪽에서 인쇄가 끝난 뒤 지우면 된다 — 다만 인쇄 프로그램이 파일을
/// 읽는 동안 지우면 안 되므로, 보통은 그냥 두고 운영체제가 치우게 한다.
pub fn prepare(doc: &Document, annots: &[Annot], font: &FontSource) -> Result<PathBuf> {
    let name = doc
        .path()
        .and_then(|p| p.file_stem())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "문서".into());

    let out = std::env::temp_dir().join(format!("{name}-인쇄-{}.pdf", std::process::id()));

    if annots.is_empty() {
        // 고친 것이 없으면 그대로 복사한다
        doc.write_to(&out)?;
        return Ok(out);
    }

    // 주석을 구워 넣으려면 문서를 고쳐야 하므로, 원본을 건드리지 않게 사본에서 한다
    let tmp = std::env::temp_dir().join(format!("{name}-원본-{}.pdf", std::process::id()));
    doc.write_to(&tmp)?;
    let result = (|| -> Result<()> {
        let mut copy = Document::open(&tmp, None)?;
        crate::annot::flatten(&mut copy, annots, font)?;
        copy.write_to(&out)
    })();
    let _ = std::fs::remove_file(&tmp);
    result?;

    Ok(out)
}

/// 인쇄가 어떻게 처리됐는지.
///
/// 환경마다 되는 방법이 달라서, 어느 길로 갔는지 쓰는 사람에게 알려 준다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PrintOutcome {
    /// 이 프로그램이 프린터에 직접 찍었다 (가장 바라는 결과)
    PrintedDirectly(usize),
    /// 쓰는 사람이 인쇄 창에서 취소했다
    Cancelled,
    /// 인쇄 명령이 들어갔다 (보통 인쇄 대화상자가 뜬다)
    SentToPrinter,
    /// 인쇄 명령이 막혀서, 기본 PDF 프로그램으로 열었다. 거기서 Ctrl+P 를 누르면 된다
    OpenedInViewer,
    /// 열지도 못해서 파일이 있는 폴더만 열었다
    RevealedInFolder(PathBuf),
}

impl PrintOutcome {
    /// 쓰는 사람에게 보여 줄 한 줄.
    pub fn message(&self) -> String {
        match self {
            PrintOutcome::PrintedDirectly(n) => format!("{n}쪽을 프린터로 보냈습니다."),
            PrintOutcome::Cancelled => "인쇄를 취소했습니다.".into(),
            PrintOutcome::SentToPrinter => "인쇄를 보냈습니다. 인쇄 창이 뜨면 프린터를 고르세요.".into(),
            PrintOutcome::OpenedInViewer => {
                "인쇄 명령이 막혀서 PDF 프로그램으로 열었습니다. 그 창에서 Ctrl+P 를 누르세요.".into()
            }
            PrintOutcome::RevealedInFolder(p) => format!(
                "자동 인쇄가 되지 않아 파일만 만들었습니다: {}  (이 파일을 열어 인쇄하세요)",
                p.display()
            ),
        }
    }
}

/// 명령 하나를 돌려 보고 성공했는지 알려 준다.
fn try_run(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// PowerShell 명령에 파일 경로를 넣을 때 따옴표를 안전하게 처리한다.
fn ps_quote(p: &Path) -> String {
    p.display().to_string().replace('\'', "''")
}

/// 운영체제에 인쇄를 맡긴다.
///
/// 한 가지 방법만 쓰지 않는다. 환경마다 되는 것이 달라서, 되는 것을 찾을 때까지
/// 차례로 시도하고 **어느 길로 갔는지** 돌려준다.
///
/// 윈도우에서는
///   1. 기본 PDF 프로그램에 '인쇄' 를 시킨다 (Print 동사)
///   2. 막히면 그냥 열어 준다 — 그 창에서 Ctrl+P
///   3. 그것도 막히면 파일 있는 폴더를 열어 준다
pub fn send_to_printer(pdf: &Path) -> Result<PrintOutcome> {
    if !pdf.is_file() {
        return Err(Error::Save(format!("인쇄할 파일이 없습니다: {}", pdf.display())));
    }

    if cfg!(target_os = "windows") {
        let q = ps_quote(pdf);

        // 1) 인쇄 동사
        if try_run(
            "powershell",
            &["-NoProfile", "-WindowStyle", "Hidden", "-Command",
              &format!("Start-Process -FilePath '{q}' -Verb Print -ErrorAction Stop")],
        ) {
            return Ok(PrintOutcome::SentToPrinter);
        }

        // 2) 기본 프로그램으로 열기 — 거기서 Ctrl+P
        if try_run(
            "powershell",
            &["-NoProfile", "-WindowStyle", "Hidden", "-Command",
              &format!("Start-Process -FilePath '{q}' -ErrorAction Stop")],
        ) {
            return Ok(PrintOutcome::OpenedInViewer);
        }

        // 3) 폴더라도 열어 준다 (explorer 는 성공해도 0 이 아닌 값을 낼 때가 있어 결과를 보지 않는다)
        let _ = Command::new("explorer").arg(format!("/select,{}", pdf.display())).spawn();
        return Ok(PrintOutcome::RevealedInFolder(pdf.to_path_buf()));
    }

    if cfg!(target_os = "macos") {
        if try_run("lpr", &[&pdf.display().to_string()]) {
            return Ok(PrintOutcome::SentToPrinter);
        }
        if try_run("open", &[&pdf.display().to_string()]) {
            return Ok(PrintOutcome::OpenedInViewer);
        }
        return Ok(PrintOutcome::RevealedInFolder(pdf.to_path_buf()));
    }

    // 리눅스
    if try_run("lp", &[&pdf.display().to_string()]) {
        return Ok(PrintOutcome::SentToPrinter);
    }
    if try_run("xdg-open", &[&pdf.display().to_string()]) {
        return Ok(PrintOutcome::OpenedInViewer);
    }
    Ok(PrintOutcome::RevealedInFolder(pdf.to_path_buf()))
}

/// 준비부터 보내기까지 한 번에.
///
/// 윈도우에서는 **이 프로그램이 직접** 프린터에 찍는다. 다른 PDF 프로그램을
/// 거치지 않으므로, PDF 기본 프로그램이 무엇으로 잡혀 있든 상관없다.
/// 직접 찍기가 안 되는 경우에만 운영체제에 넘긴다.
pub fn print(doc: &Document, annots: &[Annot], font: &FontSource) -> Result<PrintOutcome> {
    let file = prepare(doc, annots, font)?;

    #[cfg(target_os = "windows")]
    {
        match crate::doc::with_pdfium(|p| crate::print_win::print_with_dialog(p, &file)) {
            Ok(crate::print_win::WinPrintResult::Printed(n)) => {
                let _ = std::fs::remove_file(&file); // 다 찍었으면 사본은 치운다
                return Ok(PrintOutcome::PrintedDirectly(n));
            }
            Ok(crate::print_win::WinPrintResult::Cancelled) => {
                let _ = std::fs::remove_file(&file);
                return Ok(PrintOutcome::Cancelled);
            }
            Err(e) => {
                // 직접 찍기가 막혔다 — 운영체제에 넘겨 본다
                tracing_hint(&e);
            }
        }
    }

    send_to_printer(&file)
}

/// 직접 인쇄가 막혔을 때 남기는 자취. 지금은 조용히 넘어가고 다음 방법을 쓴다.
#[cfg(target_os = "windows")]
fn tracing_hint(_e: &Error) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 없는_파일은_인쇄하지_않는다() {
        let e = send_to_printer(Path::new("/없는/파일.pdf")).unwrap_err();
        assert!(e.to_string().contains("인쇄할 파일이 없습니다"), "{e}");
    }

    #[test]
    fn 어느_길로_갔는지_알려_준다() {
        assert!(PrintOutcome::SentToPrinter.message().contains("인쇄를 보냈"));
        assert!(PrintOutcome::OpenedInViewer.message().contains("Ctrl+P"));
        let m = PrintOutcome::RevealedInFolder(PathBuf::from("/어딘가/문서.pdf")).message();
        assert!(m.contains("문서.pdf"), "{m}");
    }

    #[test]
    fn 따옴표가_든_경로도_안전하게_넘긴다() {
        // PowerShell 안쪽 따옴표는 두 번 적어야 한다
        let p = PathBuf::from("/tmp/It's a test.pdf");
        assert_eq!(ps_quote(&p), "/tmp/It''s a test.pdf");
    }
}
