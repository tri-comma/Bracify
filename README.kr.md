[English](./README.en.md) | [Español](./README.es.md) | [Português](./README.pt.md) | [简体中文](./README.zh.md) | [한국어](./README.kr.md) | [日本語](./README.md)

<p align="center">
  <img src="./logo.png" alt="Bracify Logo" width="200">
</p>

# Bracify 🚀

> **HTML만으로 만드는 웹 프레임워크. 마크업만 있으면 됩니다.**
>
> 앱을 만드는 데 터미널은 필요 없습니다(GUI인 Studio로 충분합니다). CLI는 정적 빌드용 선택 도구입니다.

Bracify는 HTML 마크업만으로 웹 애플리케이션을 구축할 수 있는 프레임워크입니다.
프로그래밍이나 복잡한 환경 구축의 장벽을 낮추는 것을 목표로 하는 'HTML-first' 개발 경험을 제공합니다.

## Bracify란?

Bracify는 '마크업만으로 앱을 만들 수 있다'는 심플함을 추구합니다.

- **React/Vue에 지친 엔지니어에게**: 복잡한 빌드 설정이나 무거운 프레임워크 학습에서 해방됩니다.
- **마크업 엔지니어에게**: 프로그래밍 지식 없이도, 여러분의 HTML 기술만으로 데이터 연동까지 포함한 동작하는 웹 앱을 만들 수 있습니다.

## Demo

![Demo Animation](./demo.gif)

## Key Concepts (주요 컨셉)

- **HTML Markup Only**: 프로그램을 작성하지 않고, HTML 마크업만으로 앱을 제작합니다.
- **Terminal-free Authoring**: 페이지 작성, 미리보기, 데이터 관리에 터미널이 필요 없습니다. GUI 도구인 Bracify Studio로 모두 해결됩니다. CLI(정적 빌드용)는 선택 사항입니다.
- **Hybrid Rendering**: `file://` (CSR) 모드로 개발하고, 운영 환경에서는 그대로 서버 `https://` (SSR)로 공개 가능합니다.
- **Minimal Setup**: 프로젝트에는 설정 파일이나 빌드 단계가 필요 없습니다. 다운로드용 Studio에는 Node.js가 필요 없습니다(소스에서 실행할 때는 필요합니다. 아래 Quick Start 참고).
- **Portable**: 프로젝트는 평범한 HTML 파일입니다. 어디든 가지고 다니며 즉시 실행할 수 있습니다.

## Quick Start (빠른 시작)

간단한 페이지 작성부터 시작해 봅시다. 단 4단계면 충분합니다.

### 1. 준비

[Releases](https://github.com/tri-comma/Bracify/releases)에서 사용하는 PC에 맞는 `Bracify-Studio-…zip`을 다운로드하고, 압축을 풀어 실행합니다(Node.js 불필요). 순서는 [Install and Start](./docs/en/install.md)에 있습니다. "Source code"는 Studio가 아니므로 선택하지 마세요. `Bracify-Studio-`로 시작하는 zip이 아직 없거나 Linux를 사용하는 경우에는 [소스에서 실행](./docs/en/deployment.md#development-flow)하세요.

Studio가 실행되면 "New project"로 새 프로젝트를 만듭니다(폴더와 `index.html`이 만들어집니다). 화면에 대한 자세한 내용은 [Studio](./docs/en/studio.md)를 참고하세요.

### 2. HTML 작성

만들어진 `index.html`을 평소 쓰는 편집기로 열고(Studio의 "Show files"로 위치를 볼 수 있습니다) 내용을 다음과 같이 바꿉니다.

```html
<!DOCTYPE html>
<html>
<head>
  <!-- 데이터 소스 지정 -->
  <link data-t-source="info" href="/_sys/data/info.json">
  <script src="bracify.js"></script>
</head>
<body>
  <h1>{info.msg}</h1>
</body>
</html>
```

`<script src="bracify.js"></script>`는 클라이언트 측 엔진을 로드합니다(SPA 이동과 로컬 개발 모드에 필요하며, 자세한 내용은 [프로젝트 구조](./docs/en/project-structure.md)를 참고하세요).

### 3. 데이터 작성

`/_sys/data/info.json` 파일을 생성하고 다음 내용을 작성합니다.

```json
{
  "msg": "Hello Bracify!"
}
```

### 4. 실행

Studio에서 "Start preview"를 누른 다음 "Open preview"를 누르면 브라우저에 `Hello Bracify!`가 표시됩니다.
서버는 시작 시 `index.html`과 `info.json`을 읽고, 메모리에서 SSI(Server Side Includes)를 해결하여 응답을 반환합니다.
파일을 편집하고 저장하면 OS 수준의 모니터링을 통해 메모리의 템플릿이 즉시 업데이트됩니다.

---

## 만들 수 있는 것

기능별로 최소한의 예제를 보여 줍니다. 자세한 내용은 [문서](#문서)를 참고하세요.

### 데이터 표시(`data-t-source`와 플레이스홀더)

JSON 등의 데이터에 이름을 붙이고 `{이름.항목}`으로 텍스트나 속성에 삽입합니다. URL 파라미터는 `{?id}`로 참조할 수 있습니다.

```html
<link data-t-source="article" href="_sys/data/articles.json?id={?id}">
<h1>{article.title}</h1>
<p>{article.body}</p>
```

### 목록 표시(`data-t-list`)

반복할 요소에 지정하면 레코드 수만큼 복제됩니다. 정렬, 건수 제한, 페이지 이동은 URL 파라미터로 지정합니다.

```html
<link data-t-source="articles" href="_sys/data/articles.json?_sort=id&_order=desc&_limit=5">
<ul>
  <li data-t-list="articles"><a href="article.html?id={articles.id}">{articles.title}</a></li>
</ul>
```

### 조건 표시(`data-t-if`)

값의 존재 여부, 비교(`=`, `:gt` 등), AND(공백) / OR(쉼표)로 요소의 표시를 전환합니다.

```html
<span data-t-if="status=published">Published</span>
<div data-t-if="price:gte=1000 stock:gt=0">In stock</div>
<div data-t-if="!user.is_login"><a href="login.html">Log in</a></div>
```

### 폼 저장(서버 측 검증이 있는 Data API)

표준 `<form>`을 Data API로 보내기만 하면 데이터가 저장됩니다. `required`, `maxlength`, `pattern` 등의 제약은 서버에서도 검증되며, 실패하면 `?error=`와 함께 원래 페이지로 돌아옵니다.

```html
<form method="POST" action="/_sys/data/articles.json" data-t-redirect="articles.html">
  <input type="text" name="title" required maxlength="100">
  <input type="email" name="email" required>
  <button>Save</button>
</form>
<p>{_sys.query.error}</p>
```

### 부품과 레이아웃(`data-t-include`)

헤더 같은 공통 부품을 삽입하거나, 공통 레이아웃에 페이지 콘텐츠를 채워 넣을 수 있습니다.

```html
<!-- _parts/layout.html contains <main data-t-content="main-body"></main> -->
<body data-t-include="_parts/layout.html">
  <div data-t-content="main-body"><p>Page content</p></div>
</body>
```

### 파이프(필터)

`|`로 날짜, 숫자, 통화 형식 지정이나 문자열 자르기, 기본값 지정을 할 수 있습니다. `date`, `number`, `currency`, `uppercase`, `lowercase`, `truncate`, `default`, `ternary`, `json`, `lines`, `markdown`이 기본 제공됩니다.

```html
<p>{ article.updated_at | date: 'yyyy/mm/dd HH:MM' }</p>
<span>{ product.price | currency }</span>
<span>{ article.summary | truncate: 10 | uppercase }</span>
```

### SPA 내비게이션

내부 링크는 평범한 `<a>`만 쓰면 자동으로 전체 페이지를 새로 고치지 않는 이동이 됩니다. JavaScript는 필요 없습니다.

```html
<a href="book.html?id=1">Book</a>
```

### 로컬 모드(`file://`, 서버 불필요)

Chrome / Edge에서 `index.html`을 더블클릭해 열고 프로젝트 폴더를 선택하면 동작합니다(File System Access API 사용). 일반 `<form>`으로 등록·수정·삭제한 데이터는 내 컴퓨터의 `_sys/data/*.json`에 저장됩니다([폼 저장, 영어](./docs/en/local-mode.md#saving-forms)). 각 페이지에 이 한 줄이 필요합니다.

```html
<script src="bracify.js"></script>
```

### Studio 데이터 관리와 스캐폴드

Studio는 HTML에서 엔티티와 스키마를 자동으로 수집하여 레코드의 목록, 등록, 편집, 삭제와 목록·편집 페이지 스캐폴드 생성을 지원합니다.

## 현재의 제한

Bracify는 초기 단계의 프로젝트입니다. 다음 사항을 이해하고 사용해 주세요.

- **로컬 모드의 폼 저장은 Chrome / Edge에서만 가능합니다**. 로그인, 비밀번호, 파일, 확인 화면, 알림은 사용할 수 없습니다([폼 저장, 영어](./docs/en/local-mode.md#saving-forms)).
- **인증은 관리자 로그인과 회원뿐입니다.** 공개한 사이트(프로덕션 모드)에서는 관리자만 데이터를 쓸 수 있고, 누구나 보낼 수 있는 폼은 `data-t-access="public"`으로 엽니다([관리자 로그인, 영어](./docs/en/auth.md)). 방문자는 [회원(영어)](./docs/en/members.md)으로 등록하고 로그인할 수 있으며, 자신이 등록한 레코드만 수정·삭제·조회하도록 할 수도 있습니다. 외부 서비스 로그인과 2단계 인증은 아직 없습니다.
- **파일 업로드는 서버 모드에서만 동작합니다**. 로컬 모드(`file://`)와 정적 빌드는 업로드한 파일을 다루지 않습니다([파일 업로드](./docs/en/files.md)).
- **사이트는 SSH로 로그인할 수 있는 Linux 서버에 공개합니다.** Studio의 "Publish"로 자신의 서버(VPS 등)에 사이트를 공개하고 갱신할 수 있습니다([배포, 영어](./docs/en/deployment.md#publishing-from-studio)). 특정 호스팅 서비스를 위한 기능은 없습니다. 읽기 전용 사이트라면 정적 빌드를 정적 호스팅에 올릴 수도 있습니다.

## 문서

자세한 사양은 `docs/`에 있습니다. 레퍼런스는 영어와 일본어로 제공됩니다.

| 파일 | 내용 |
| --- | --- |
| [`docs/en/README.md`](./docs/en/README.md) | 문서 목차 |
| [`docs/en/studio.md`](./docs/en/studio.md) | Bracify Studio(프로젝트 목록, 미리보기, 데이터 관리, 스캐폴드) |
| [`docs/en/project-structure.md`](./docs/en/project-structure.md) | 프로젝트 구조, 렌더링(SSR / CSR / SPA), 클라이언트 측 엔진 로드 |
| [`docs/en/attributes.md`](./docs/en/attributes.md) | 커스텀 속성(`data-t-include`, `data-t-source`, `data-t-list`, `data-t-if` 등), 폼과 데이터 저장 |
| [`docs/en/pipes.md`](./docs/en/pipes.md) | 파이프(필터)와 기본 제공 필터 |
| [`docs/en/data-api.md`](./docs/en/data-api.md) | Data API(데이터 조작, 서버 측 검증, 값의 타입)와 조회 조건 |
| [`docs/en/system-variables.md`](./docs/en/system-variables.md) | `_sys` 예약 변수와 시스템 속성 |
| [`docs/en/local-mode.md`](./docs/en/local-mode.md) | 로컬 개발 모드(`file://`) |
| [`docs/en/database.md`](./docs/en/database.md) | 데이터베이스 설정과 라우팅 우선순위 |
| [`docs/en/deployment.md`](./docs/en/deployment.md) | 빌드, 배포, 개발 흐름 |
| [`docs/en/security.md`](./docs/en/security.md) | 보안 |

## 예제 (Examples)

[`examples/`](./examples/) 폴더에는 문서의 주요 기능을 사용하는 실용 예제 앱 "Bracify Books"(장서 / 독서 기록 앱)가 있습니다. 같은 파일이 서버 모드(SSR + SQLite)와 로컬 `file://` 개발 모드 양쪽에서 그대로 동작합니다. 실행 방법과 기능별 파일 대응표는 [`examples/README.md`](./examples/README.md)를 참고하세요.

## 기여하기 (Contributing)

이 프로젝트는 작성자 1인이 개발하는 방침이므로 제3자의 Pull Request는 받지 않습니다. 버그 보고, 기능 제안, 질문 등의 Issue는 환영합니다. 자세한 내용은 [CONTRIBUTING.md](CONTRIBUTING.md)를 참조하세요.
