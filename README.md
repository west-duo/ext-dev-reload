# ext-dev-reload

크롬 확장(Manifest V3)을 다시 빌드한 뒤 `chrome://extensions` 에서 새로고침을 누르지 않고, **웹 페이지에서 이벤트 하나를 보내** 확장을 다시 읽게 하는 개발용 도구다. 브라우저를 다루지만 `chrome://` 화면은 열지 못하는 자동화 도구를 위해 만들었다.

확장 소스는 고치지 않는다. 빌드가 끝난 폴더에 파일을 덧붙이므로 Vite·webpack 을 쓰는 확장에도, 빌드 도구가 없는 확장에도 붙는다. 의존성은 없다(Node 20 이상).

> Reload an unpacked Chrome extension by dispatching a DOM event from a web page. Works on any MV3 extension folder, with or without a bundler. Development builds only.

## 붙이는 법

### 빌드 도구가 있는 확장

빌드 결과 폴더를 그 자리에서 개발용으로 바꾼다. 이미 크롬에 올려 둔 폴더라면 확장 ID 와 저장된 데이터가 그대로 남는다.

```json
"scripts": {
  "build": "vite build",
  "postbuild": "ext-dev-reload check dist",
  "build:dev": "vite build && ext-dev-reload apply dist --name my-extension"
},
"devDependencies": {
  "@west-duo/ext-dev-reload": "github:west-duo/ext-dev-reload#v0.1.0"
}
```

### 빌드 도구가 없는 확장

소스 폴더는 바꾸지 않고 사본을 만든다. 크롬에는 사본 폴더를 「압축해제된 확장 프로그램을 로드」로 올린다. 폴더가 달라지므로 확장 ID 도 달라지고, 저장된 데이터는 따로 쌓인다.

```
npx github:west-duo/ext-dev-reload#v0.1.0 apply . --name my-extension --out dist-dev
```

사본 폴더 안에는 `.gitignore` 가 함께 생겨 git 에 잡히지 않는다. 같은 명령을 다시 실행하면 사본이 소스와 같아지고, 소스에서 사라진 파일은 사본에서도 지운다. 이 도구가 만들지 않은 폴더나 다른 이름으로 만든 폴더는 덮어쓰지 않는다.

`--out` 은 이미 크롬에 올린 개발용 폴더를 다른 곳의 빌드로 바꿀 때도 쓴다(예: 작업 브랜치의 `dist` 를 지금 올라와 있는 폴더로).

### 처음 한 번

개발용 폴더를 올리거나 처음 덧붙인 뒤에는 `chrome://extensions` 에서 직접 새로고침해야 한다. 신호를 받을 코드가 그때 처음 올라간다. **개발자 모드는 켜 둔다** — 꺼져 있으면 크롬이 새로고침 때 확장을 끈다.

## 쓰는 법

`apply` 가 그 확장에 맞는 코드를 찍어 준다. 확장이 원래 동작하는 사이트의 탭에서 실행한다.

```js
// 1. 새로고침
document.dispatchEvent(new Event('dev-reload:my-extension'))
// 2. 탭을 새로 연 뒤 지금 올라온 빌드 확인 — apply 가 찍은 「빌드」 값과 같아야 한다
document.documentElement.getAttribute('data-dev-reload-my-extension')
```

| 값 | 뜻 |
|---|---|
| `2026-12-26T05:41:06.123Z 3de1d0e53a9e` | 올라온 빌드의 시각과 내용 해시 |
| `reloading` | 신호를 보냈다. 이 탭은 아직 옛 확장에 붙어 있으니 새로 연다 |
| `stale` | 확장이 이미 새로고침돼 이 탭의 신호는 닿지 않는다. 탭을 새로 연 뒤 보낸다 |
| 없음 | 개발용 빌드가 아니거나, 확장이 꺼졌거나, 신호를 받는 주소가 아니다 |

- 신호를 받는 주소는 확장의 `content_scripts` 주소와 같다. 콘텐츠 스크립트가 없는 확장은 `http://localhost/*`·`http://127.0.0.1/*` 이고, `--match` 로 바꾼다(여러 번 줄 수 있다).
- `chrome://extensions` 에는 버전이 `1.2.3-dev (2026-12-26 05:41 UTC)` 로 보인다.
- 짧은 시간에 새로고침을 여러 번 되풀이하면 크롬이 확장을 끌 수 있다. 빌드 한 번에 신호 한 번만 보낸다.

## 스토어용에 섞이지 않게

```
ext-dev-reload check dist
ext-dev-reload check my-extension-1.2.3.zip
```

폴더나 zip 에 개발용 파일·코드·매니페스트 항목·`-dev` 표시가 하나라도 있으면 종료 코드 1 로 끝난다. 스토어용 빌드 뒤와, 올리기 직전의 zip 에 건다.

## 더해지는 것

개발용 폴더에만 들어간다. `permissions`·`host_permissions` 는 바꾸지 않는다.

- `ext-dev-reload/` 폴더: 신호를 받는 콘텐츠 스크립트와, `chrome.runtime.reload()` 를 부르는 작은 확장 페이지
- `manifest.json`: 위 콘텐츠 스크립트 하나, 그 페이지를 여는 `web_accessible_resources` 하나, `version_name`

서비스 워커는 건드리지 않는다. 워커가 깨진 빌드가 올라가도 다음 빌드로 새로고침할 수 있어야 하기 때문이다. 매니페스트가 가리키는 파일이 빠진 빌드는 새로고침하면 크롬이 확장을 내려 버리므로 `apply` 가 거절한다.

신호를 받는 주소의 페이지라면 누구나 개발용 확장을 새로고침시킬 수 있다. 할 수 있는 일은 새로고침뿐이지만, 개발용 폴더를 다른 사람에게 나눠 주지 않는다.

## 시험

```
npm test
```

`test/chromium.mjs` 는 임시 프로필의 크로미움에서 실제 새로고침을 확인한다. 쓰는 법은 파일 머리에 있다.
