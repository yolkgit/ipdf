//! 한글 글꼴 — 시스템에 있는 것을 찾아 쓴다.
//!
//! egui 기본 글꼴에는 한글이 없어서 넣지 않으면 모두 네모(□)로 나온다.
//! 글꼴을 프로그램에 넣어 버리면 파일이 10MB 넘게 커지므로, 운영체제에
//! 이미 있는 것을 쓴다. 못 찾으면 글꼴 없이도 돌아가되 한 번 알린다.

use std::path::{Path, PathBuf};

/// 운영체제별로 찾아볼 글꼴. 위에 있는 것을 먼저 쓴다.
fn candidates() -> &'static [&'static str] {
    if cfg!(target_os = "windows") {
        &[
            r"C:\Windows\Fonts\malgun.ttf",      // 맑은 고딕
            r"C:\Windows\Fonts\malgunsl.ttf",
            r"C:\Windows\Fonts\gulim.ttc",       // 굴림
            r"C:\Windows\Fonts\batang.ttc",      // 바탕
        ]
    } else if cfg!(target_os = "macos") {
        &[
            "/System/Library/Fonts/AppleSDGothicNeo.ttc",
            "/Library/Fonts/AppleGothic.ttf",
        ]
    } else {
        &[
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/opentype/noto/NotoSansKR-Regular.otf",
            "/usr/share/fonts/truetype/noto/NotoSansKR-Regular.ttf",
            "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
        ]
    }
}

/// 찾은 글꼴 파일 경로. `IPDF_FONT` 로 직접 지정할 수도 있다.
pub fn find_korean_font() -> Option<PathBuf> {
    if let Ok(v) = std::env::var("IPDF_FONT") {
        let p = PathBuf::from(v);
        if p.is_file() {
            return Some(p);
        }
    }
    candidates().iter().map(Path::new).find(|p| p.is_file()).map(Path::to_path_buf)
}

/// egui 에 한글 글꼴을 끼워 넣는다. 넣었으면 `true`.
pub fn install(ctx: &egui::Context) -> bool {
    let Some(path) = find_korean_font() else {
        return false;
    };
    let Ok(bytes) = std::fs::read(&path) else {
        return false;
    };

    let mut fonts = egui::FontDefinitions::default();
    fonts.font_data.insert(
        "korean".to_owned(),
        std::sync::Arc::new(egui::FontData::from_owned(bytes)),
    );

    // 기본 글꼴보다 앞에 둔다 — 한글이 먼저 이 글꼴에서 찾아진다
    for family in [egui::FontFamily::Proportional, egui::FontFamily::Monospace] {
        fonts.families.entry(family).or_default().insert(0, "korean".to_owned());
    }

    ctx.set_fonts(fonts);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 운영체제에_맞는_목록을_본다() {
        let c = candidates();
        assert!(!c.is_empty());
        if cfg!(target_os = "windows") {
            assert!(c[0].contains("malgun"), "{:?}", c[0]);
        } else if cfg!(target_os = "linux") {
            assert!(c.iter().any(|p| p.contains("Noto") || p.contains("Nanum")));
        }
    }

    #[test]
    fn 환경변수로_지정한_글꼴이_먼저다() {
        // 실제로 있는 파일을 가리켜야 쓰인다
        let existing = candidates().iter().map(Path::new).find(|p| p.is_file());
        let Some(real) = existing else {
            eprintln!("시스템 글꼴이 없어 건너뜀");
            return;
        };
        let old = std::env::var("IPDF_FONT").ok();
        std::env::set_var("IPDF_FONT", real);
        assert_eq!(find_korean_font().as_deref(), Some(real));

        // 없는 경로를 주면 무시하고 다음 후보로 넘어간다
        std::env::set_var("IPDF_FONT", "/없는/글꼴.ttf");
        assert_eq!(find_korean_font().as_deref(), Some(real));

        match old {
            Some(v) => std::env::set_var("IPDF_FONT", v),
            None => std::env::remove_var("IPDF_FONT"),
        }
    }
}
