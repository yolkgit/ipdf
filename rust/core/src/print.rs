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

/// 운영체제에 인쇄를 맡긴다.
///
/// 보통은 인쇄 대화상자가 뜬다(운영체제와 기본 프로그램에 따라 다르다).
/// 어떤 프린터로 보낼지, 몇 부 뽑을지는 그 창에서 고른다.
pub fn send_to_printer(pdf: &Path) -> Result<()> {
    if !pdf.is_file() {
        return Err(Error::Save(format!("인쇄할 파일이 없습니다: {}", pdf.display())));
    }

    let output = if cfg!(target_os = "windows") {
        // PowerShell 은 윈도우에 늘 있다. Print 동사는 기본 PDF 프로그램을 거친다.
        Command::new("powershell")
            .args(["-NoProfile", "-Command"])
            .arg(format!(
                "Start-Process -FilePath '{}' -Verb Print",
                pdf.display().to_string().replace('\'', "''")
            ))
            .output()
    } else if cfg!(target_os = "macos") {
        Command::new("lpr").arg(pdf).output()
    } else {
        Command::new("lp").arg(pdf).output()
    };

    match output {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr);
            let hint = if cfg!(target_os = "windows") {
                "PDF 를 여는 기본 프로그램이 지정되어 있는지 확인해 주세요."
            } else {
                "프린터가 설정되어 있는지 확인해 주세요 (lp 명령)."
            };
            Err(Error::Save(format!(
                "인쇄를 보내지 못했습니다.\n  {hint}\n  {}",
                err.trim()
            )))
        }
        Err(e) => Err(Error::Save(format!(
            "인쇄 명령을 실행하지 못했습니다: {e}\n  \
             대신 '새 이름으로' 저장한 뒤 그 파일을 직접 인쇄해 주세요."
        ))),
    }
}

/// 준비부터 보내기까지 한 번에. 만든 임시 파일 경로를 돌려준다.
pub fn print(doc: &Document, annots: &[Annot], font: &FontSource) -> Result<PathBuf> {
    let file = prepare(doc, annots, font)?;
    send_to_printer(&file)?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 없는_파일은_인쇄하지_않는다() {
        let e = send_to_printer(Path::new("/없는/파일.pdf")).unwrap_err();
        assert!(e.to_string().contains("인쇄할 파일이 없습니다"), "{e}");
    }
}
