# iPDF — PDF 뷰어 · 편집기

내 PC의 PDF를 열어 표시하고, 고치고, 저장합니다.
**PDF 파일은 이 컴퓨터를 떠나지 않습니다** — 모든 처리가 브라우저 안에서 이뤄지고
서버는 앱 파일을 내려주는 일만 합니다.

> **두 가지 판이 있습니다.**
> 이 문서는 **브라우저 판**(Node + 브라우저, 지금 쓰고 있는 것)을 설명합니다.
> 설치해서 쓰는 **네이티브 프로그램 판**(Rust)은 [`rust/`](rust/) 폴더에 있습니다 —
> `.exe` 하나로 돌고, PDF 더블클릭·아이콘 연결이 운영체제 정식 방식으로 됩니다.
> 자세한 내용은 [`rust/README.md`](rust/README.md).

## 실행

```bash
npm install     # 라이브러리 복사까지 자동으로 됩니다
npm start
```

→ http://localhost:3009

Node 22 이상이 필요합니다. **실행에 필요한 외부 라이브러리는 없습니다**
(설치되는 것들은 브라우저에 넣을 파일을 복사하고 테스트를 돌리기 위한 것뿐입니다).

## 어떤 브라우저에서 쓰나

| | 파일 열기 | 저장 |
|---|---|---|
| **Windows — Edge · Chrome** | 파일 선택 | **원본에 그대로 덮어쓰기** (Ctrl+S) |
| iPhone · iPad — Safari | 파일 선택 | 새 파일로 내려받기 · 공유 |
| Firefox | 파일 선택 | 새 파일로 내려받기 |

아크로뱃처럼 "열어서 고치고 Ctrl+S" 하려면 **Windows에서 Edge나 Chrome**을 쓰세요.
iOS Safari에는 파일 덮어쓰기 기능(File System Access API)이 없어 내려받기로 대신합니다.

주소창 오른쪽의 설치 버튼(또는 iOS의 `공유 → 홈 화면에 추가`)을 누르면
앱처럼 창 하나로 띄울 수 있습니다.

## 할 수 있는 것

**보기** — 화면 아래 상태 막대에 모여 있습니다.

- **쪽 넘기기** `‹ ›` 또는 번호를 직접 적고 Enter (`PageUp`/`PageDown`/`Home`/`End`)
- **확대·축소** `－ ＋` 또는 배율 고르개(너비 맞춤 · 전체 보기 · 50~400%)
- **나열 방식** `▤` 이어서 · `▢` 한 장씩 · `▥` 두 장씩(책처럼)
- **보기 회전** `⟳` — 화면만 돌려 봅니다 (원본은 그대로)

그 밖에 문서 안 낱말 찾기, 글자 선택·복사, 인쇄

**표시하기** — 글상자, 형광펜, 펜(iPad에서 Apple Pencil 필압), 사각형·원·화살표·선,
이미지 넣기, 서명·도장 찍기

**서명 · 도장** — 여러 개를 이름 붙여 등록해 두고 문서마다 골라 찍습니다.
상단 `✒ 서명·도장` 에서 관리하고, 도구 막대의 서명/도장 버튼을 누르면 무엇을 찍을지 고릅니다.
하나만 등록해 두었으면 묻지 않고 바로 찍히고, 고른 뒤에는 여러 곳에 이어서 찍을 수 있습니다(Esc로 해제).
도장은 인감 사진을 올리거나 이름으로 만들 수 있고, 서명은 직접 그리거나 이미지로 올립니다.

- **크기는 mm 로 정합니다.** 보관함에서 도장마다 가로 크기를 지정해 두면 늘 그 크기로 찍힙니다
  (기본 도장 18mm, 서명 32mm — 막도장이 15~18mm, 법인 인감이 20~30mm 정도입니다).
- 찍은 뒤에도 **끌어서 옮기거나** 모서리 손잡이로 크기를 바꿀 수 있습니다.
  이미 찍힌 도장을 누르면 그 위에 또 찍히지 않고 그것이 잡힙니다.
- 크기를 바꿀 때 원본 비율이 유지됩니다. 일부러 찌그러뜨리려면 `Shift` 를 누른 채 끄세요.
- 지금 고른 표시의 크기는 화면 아래 상태 막대에 mm 로 표시됩니다.

**회전** — 표시를 고르면 위쪽에 회전 손잡이(⟳)가 나옵니다. 끌어서 돌리고,
`Shift` 를 누른 채 돌리면 15°씩 딱딱 맞습니다. 각도는 상태 막대에 표시됩니다.
도장·서명·이미지는 물론 글상자, 도형, 형광펜, 펜 자국까지 돌아갑니다
(선·화살표는 끝점을 옮겨 각도를 바꿉니다).

**고치기** — 원본에 인쇄된 글자 수정(아래 한계 참고), PDF 양식 칸 채우기

**페이지** — 왼쪽 **쪽 미리보기에서 직접 관리**합니다.

- 넣은 표시(도장·형광펜 등)가 **쪽 미리보기에도 그대로 보입니다**
- 클릭해서 고르고, `Ctrl(⌘)+클릭` 으로 여러 장, `Shift+클릭` 으로 범위 선택
- **끌어다 놓아 순서 바꾸기** (여러 장을 한꺼번에도 됩니다)
- 고른 뒤 위쪽 단추로 왼쪽/오른쪽 회전 · 복제 · 추출 · 삭제
- `📄 페이지` 메뉴에는 문서 전체에 관한 것만 둡니다 —
  전체 회전, 빈 페이지 넣기, 다른 PDF 붙이기, 사진을 PDF로 만들기

**그 밖에** — 실행 취소·다시 실행(Ctrl+Z / Ctrl+Y), 최근 파일, 문서 정보 보기

실행 취소는 **페이지를 지우거나 순서를 바꾼 것까지** 되돌립니다.
다만 되돌리기용으로 예전 PDF를 들고 있어야 해서, 페이지 작업은 최근 8번까지만 되돌아갑니다.

### 단축키

| | |
|---|---|
| Ctrl+O / Ctrl+S / Ctrl+Shift+S | 열기 / 저장 / 다른 이름으로 |
| Ctrl+Z / Ctrl+Y | 실행 취소 / 다시 실행 |
| Ctrl+F / Ctrl+P | 찾기 / 인쇄 |
| Ctrl+`+` `-` `0` | 확대 / 축소 / 너비 맞춤 |
| PageUp / PageDown | 이전 쪽 / 다음 쪽 |
| Home / End | 첫 쪽 / 마지막 쪽 |
| V T H P R A | 선택 · 텍스트 · 형광펜 · 펜 · 사각형 · 화살표 |
| Delete / Esc | 선택한 표시 지우기 / 도구 해제 |
| 방향키 (Shift로 크게) | 선택한 표시 미세 이동 |
| 회전 손잡이 + Shift | 15°씩 맞춰 돌리기 |
| 크기 손잡이 + Shift | 비율 무시하고 늘리기 |

## 미리 알아두실 것

**저장하면 표시가 PDF에 구워집니다.** 저장 후에는 그 표시를 다시 끌거나 지울 수 없습니다.
어느 PDF 프로그램에서 열어도 똑같이 보이는 대신, 되돌릴 수 없다는 뜻입니다.
원본을 남기려면 `다른 이름으로 저장`을 쓰세요.

**원본 글자 수정은 제한적입니다.** PDF는 워드 문서가 아니라 "글자를 어디에 찍을지"만 적힌
그림에 가깝습니다. 그래서 원래 글자를 배경색으로 덮고 그 자리에 새로 쓰는 방식으로 흉내냅니다.

- 문단이 다시 흐르지 않습니다 — 글자가 길어지면 옆으로 넘칩니다
- 글꼴이 원본과 달라집니다 (한글은 Noto Sans KR로 그려집니다)
- 배경이 흰색이 아니면 덮은 자리가 티납니다 → 수정 창에서 배경색을 맞춰 주세요
- 스캔한 이미지 PDF는 글자 정보가 없어 손댈 수 없습니다

오탈자, 날짜·금액 정정 정도에는 충분히 쓸 만합니다.

**암호가 걸린 PDF는 열 수 없습니다.** 암호를 걸어 저장하는 기능도 없습니다.

## 개발

```bash
npm test              # 저장된 PDF를 실제로 렌더해 픽셀로 검사합니다
npm run vendor        # 브라우저용 라이브러리를 node_modules 에서 다시 복사
npm run icons         # PWA 아이콘 다시 생성
node scripts/sample.mjs   # 모든 표시 종류가 든 견본 PDF·PNG 생성
```

### 한글 글꼴에 관한 중요한 메모

한글을 PDF에 넣는 경로에는 눈에 잘 안 띄는 함정이 두 개 있습니다. 둘 다 **글자 추출로는
멀쩡해 보이고 실제로 렌더해 봐야만** 드러나기 때문에, 테스트가 픽셀을 셉니다.

1. **`pdf-lib` 의 `subset: true` 를 쓰면 안 됩니다.** CJK 글리프 외곽선이 깨져
   "복사는 되는데 화면에는 안 보이는" PDF가 만들어집니다 (pdf-lib #1232).
   대신 harfbuzz(`public/js/fontsubset.js`)로 먼저 정확히 잘라낸 뒤
   pdf-lib 에는 통째로 넘깁니다. 10MB → 20~30KB.

2. **서브셋에서 OpenType 레이아웃 기능(GSUB/GPOS)을 빼야 합니다.**
   남겨두면 한글 사이의 공백이 다른 글리프로 치환되는데, pdf-lib 이 그 글리프의 폭을
   `/W` 배열에 넣지 못해 기본폭 1em 이 적용됩니다. 그러면 띄어쓰기가 한 글자만큼
   벌어지고 줄바꿈 계산도 어긋납니다.

## 구성

```
server.js                 정적 파일 서버 (외부 라이브러리 없음)
public/
  index.html  css/app.css
  js/
    main.js               앱 배선 — 열기·저장·메뉴·단축키
    pagepanel.js          쪽 미리보기 — 고르기·끌어놓기·페이지 작업
    files.js              파일 열기/저장, 최근 파일
    db.js                 IndexedDB (최근 파일 · 서명·도장 보관함)
    stamplib.js           서명·도장 보관함 (여러 개 등록, 이미지 축소)
    stamps.js             보관함 관리 · 찍을 것 고르기 화면
    fontsubset.js         harfbuzz WASM 한글 글꼴 서브셋
    history.js            실행 취소 / 다시 실행
    viewer/pdfviewer.js   pdf.js 래퍼 — 렌더·확대·좌표 변환
    editor/
      overlay.js          표시 레이어 (끌기·크기조절·선택)
      tools.js            도구 막대
      draw.js             표시 → PDF 그리기
      export.js           저장(굽기)
      pages.js            페이지 조작
      forms.js            PDF 양식 칸
      textedit.js         원본 글자 덮어쓰기
      signpad.js          손글씨 서명 · 이름 도장
```

## 서버에 올리기 (Docker)

```bash
git clone https://github.com/yolkgit/ipdf.git ~/ipdf
cd ~/ipdf
cp .env.example .env          # 포트가 겹치면 여기서 바꾼다
docker compose up -d --build
```

이미지는 2단계로 만들어집니다. 브라우저용 라이브러리(`public/vendor`)를 뽑는 데는
devDependencies 가 100MB 가까이 필요하지만 `server.js` 는 Node 내장 모듈만 쓰므로,
실행용 이미지에는 `node_modules` 가 들어가지 않습니다.

### ⚠ 반드시 HTTPS 뒤에 두세요

평문 HTTP 로 열면 브라우저가 **보안 컨텍스트로 보지 않아** 이 앱의 핵심 기능이 막힙니다.

| 기능 | HTTPS | 평문 HTTP |
|---|---|---|
| 열기 · 편집 · 인쇄 | ✅ | ✅ |
| **Ctrl+S 원본 덮어쓰기** | ✅ | ❌ 내려받기로 대체 |
| 앱으로 설치 (PWA) | ✅ | ❌ |
| 오프라인 사용 | ✅ | ❌ |

nginx 설정은 `deploy/nginx/ipdf.soritok.com.conf` 에 있습니다.

```bash
sudo cp deploy/nginx/ipdf.soritok.com.conf /etc/nginx/sites-available/ipdf.soritok.com
sudo ln -s /etc/nginx/sites-available/ipdf.soritok.com /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d ipdf.soritok.com
```

설정에는 80 포트만 적혀 있습니다. `certbot --nginx` 가 443 블록과 80→443 넘김을 알아서 덧붙입니다.

Caddy 라면 `내도메인 { reverse_proxy 127.0.0.1:3009 }` 한 줄이면 HTTPS 까지 자동입니다.

## 라이선스

이 프로그램은 **MIT 라이선스**입니다 (`LICENSE`). 자유롭게 쓰고 고치고 배포하셔도 됩니다.

함께 담겨 배포되는 것들은 각자의 라이선스를 따릅니다.

| | 라이선스 | 위치 |
|---|---|---|
| Noto Sans KR (글꼴) | SIL Open Font License 1.1 | `public/fonts/OFL-NotoSansKR.txt` |
| pdf.js | Apache License 2.0 | `public/vendor/pdfjs/` |
| pdf-lib | MIT | — |
| fontkit (`@pdf-lib/fontkit`) | MIT | — |
| harfbuzzjs (`hb-subset.wasm`) | MIT / HarfBuzz "Old MIT" | — |

`public/vendor/` 는 저장소에 담지 않고 `npm install` 때 `node_modules` 에서 복사해 옵니다
(`scripts/vendor.js`). 각 라이선스 원문은 그 과정에서 함께 복사됩니다.
