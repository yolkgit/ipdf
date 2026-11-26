//! 도장·서명 보관함.
//!
//! 그림 파일을 불러와 이름을 붙여 두고, 쪽 위에 찍는다.
//! 보관함 목록은 프로그램을 닫아도 남도록 설정 폴더에 적어 둔다
//! (그림 자체는 원래 자리에 그대로 두고 경로만 기억한다).

use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Stamp {
    pub name: String,
    pub path: PathBuf,
    pub image: image::DynamicImage,
}

impl Stamp {
    /// 그림 비율. 너비를 정하면 높이가 따라온다.
    pub fn aspect(&self) -> f32 {
        let (w, h) = (self.image.width().max(1), self.image.height().max(1));
        h as f32 / w as f32
    }

    pub fn height_for(&self, width: f32) -> f32 {
        width * self.aspect()
    }
}

#[derive(Debug, Default)]
pub struct StampLibrary {
    items: Vec<Stamp>,
    /// 지금 고른 도장
    current: Option<usize>,
}

impl StampLibrary {
    pub fn items(&self) -> &[Stamp] {
        &self.items
    }

    pub fn current_index(&self) -> Option<usize> {
        self.current
    }

    pub fn current(&self) -> Option<&Stamp> {
        self.current.and_then(|i| self.items.get(i))
    }

    pub fn select(&mut self, index: usize) {
        if index < self.items.len() {
            self.current = Some(index);
        }
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// 그림 파일을 불러와 보관함에 넣는다. 넣은 것이 바로 골라진다.
    pub fn add_from_file(&mut self, path: impl AsRef<Path>) -> Result<(), String> {
        let path = path.as_ref();
        let image = image::open(path).map_err(|e| {
            format!(
                "그림을 열지 못했습니다: {}\n  {e}\n  PNG · JPG 파일을 골라 주세요.",
                path.display()
            )
        })?;

        // 너무 큰 그림은 줄인다 — PDF 가 쓸데없이 커진다
        const MAX_SIDE: u32 = 1200;
        let image = if image.width().max(image.height()) > MAX_SIDE {
            image.resize(MAX_SIDE, MAX_SIDE, image::imageops::FilterType::Lanczos3)
        } else {
            image
        };

        let name = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "도장".into());

        // 같은 파일이 이미 있으면 바꿔 넣는다
        if let Some(i) = self.items.iter().position(|s| s.path == path) {
            self.items[i] = Stamp { name, path: path.to_path_buf(), image };
            self.current = Some(i);
        } else {
            self.items.push(Stamp { name, path: path.to_path_buf(), image });
            self.current = Some(self.items.len() - 1);
        }
        Ok(())
    }

    pub fn remove(&mut self, index: usize) {
        if index >= self.items.len() {
            return;
        }
        self.items.remove(index);
        self.current = match self.current {
            Some(c) if c == index => None,
            Some(c) if c > index => Some(c - 1),
            other => other,
        };
    }

    pub fn rename(&mut self, index: usize, name: impl Into<String>) {
        if let Some(s) = self.items.get_mut(index) {
            let name = name.into();
            if !name.trim().is_empty() {
                s.name = name;
            }
        }
    }

    // ── 보관함 목록 기억하기 ──────────────────────────────────

    fn list_file() -> Option<PathBuf> {
        let base = if cfg!(target_os = "windows") {
            std::env::var_os("APPDATA").map(PathBuf::from)
        } else {
            std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config"))
        }?;
        Some(base.join("ipdf").join("stamps.txt"))
    }

    /// 지난번에 쓰던 도장들을 다시 불러온다. 파일이 없어졌으면 조용히 건너뛴다.
    pub fn load_remembered(&mut self) {
        let Some(f) = Self::list_file() else { return };
        let Ok(text) = std::fs::read_to_string(&f) else { return };
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            // "이름\t경로" 로 적어 둔다
            let (name, path) = match line.split_once('\t') {
                Some((n, p)) => (Some(n.to_string()), PathBuf::from(p)),
                None => (None, PathBuf::from(line)),
            };
            if path.is_file() && self.add_from_file(&path).is_ok() {
                if let (Some(n), Some(last)) = (name, self.items.last_mut()) {
                    last.name = n;
                }
            }
        }
        self.current = if self.items.is_empty() { None } else { Some(0) };
    }

    /// 보관함 목록을 적어 둔다. 실패해도 프로그램은 그대로 돌아간다.
    pub fn remember(&self) {
        let Some(f) = Self::list_file() else { return };
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let text: String = self
            .items
            .iter()
            .map(|s| format!("{}\t{}\n", s.name, s.path.display()))
            .collect();
        let _ = std::fs::write(&f, text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_stamp(name: &str, w: u32, h: u32) -> Stamp {
        Stamp {
            name: name.into(),
            path: PathBuf::from(format!("/없는/{name}.png")),
            image: image::DynamicImage::new_rgba8(w, h),
        }
    }

    #[test]
    fn 비율로_높이를_구한다() {
        let s = fake_stamp("도장", 200, 100);
        assert!((s.aspect() - 0.5).abs() < 0.001);
        assert!((s.height_for(80.0) - 40.0).abs() < 0.001);

        // 세로로 긴 서명
        let sign = fake_stamp("서명", 100, 300);
        assert!((sign.height_for(50.0) - 150.0).abs() < 0.001);
    }

    #[test]
    fn 크기가_0_이어도_나누기_오류가_나지_않는다() {
        let s = Stamp {
            name: "빈".into(),
            path: PathBuf::new(),
            image: image::DynamicImage::new_rgba8(0, 0),
        };
        assert!(s.aspect().is_finite());
    }

    #[test]
    fn 고르기와_지우기가_어긋나지_않는다() {
        let mut lib = StampLibrary::default();
        lib.items.push(fake_stamp("가", 10, 10));
        lib.items.push(fake_stamp("나", 10, 10));
        lib.items.push(fake_stamp("다", 10, 10));

        lib.select(2);
        assert_eq!(lib.current().map(|s| s.name.as_str()), Some("다"));

        // 앞의 것을 지우면 고른 것이 따라 당겨진다
        lib.remove(0);
        assert_eq!(lib.current().map(|s| s.name.as_str()), Some("다"));

        // 고른 것을 지우면 아무것도 안 골라진 상태
        let cur = lib.current_index().unwrap();
        lib.remove(cur);
        assert!(lib.current().is_none());
    }

    #[test]
    fn 없는_번호를_골라도_멈추지_않는다() {
        let mut lib = StampLibrary::default();
        lib.select(5);
        assert!(lib.current().is_none());
        lib.remove(5);
        assert!(lib.is_empty());
    }

    #[test]
    fn 빈_이름으로는_바꾸지_않는다() {
        let mut lib = StampLibrary::default();
        lib.items.push(fake_stamp("원래이름", 10, 10));
        lib.rename(0, "   ");
        assert_eq!(lib.items[0].name, "원래이름");
        lib.rename(0, "새이름");
        assert_eq!(lib.items[0].name, "새이름");
    }

    #[test]
    fn 없는_그림은_불러오지_않는다() {
        let mut lib = StampLibrary::default();
        let e = lib.add_from_file("/없는/그림.png").unwrap_err();
        assert!(e.contains("그림을 열지 못했습니다"), "{e}");
        assert!(lib.is_empty());
    }
}
