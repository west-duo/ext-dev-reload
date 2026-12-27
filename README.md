# ext-dev-reload

크롬 확장(Manifest V3)을 고칠 때마다 `chrome://extensions` 를 열어 새로고침을 누르는 일을 없애는 개발용 도구. **웹 페이지에서 이벤트 하나를 보내면** 확장이 파일을 다시 읽습니다.

브라우저 자동화 도구와 코딩 에이전트는 대개 `chrome://` 화면을 열지 못합니다. 이 도구를 붙이면 빌드 → 새로고침 → 화면 확인을 사람 손 없이 이을 수 있습니다.

- **빌드 도구를 가리지 않습니다.** 확장 소스를 고치지 않고, 완성된 폴더에 파일을 덧붙입니다. Vite·webpack 을 쓰는 확장도, `manifest.json` 을 바로 올리는 확장도 됩니다.
- **지금 올라온 빌드가 무엇인지** 페이지에서 확인할 수 있습니다.
- **스토어용에 섞이면 실패하는 검사**가 함께 들어 있습니다.
- 의존성이 없습니다. Node.js 20 이상이 필요합니다.

개인이 틈틈이 관리하는 도구라 모든 요청을 받지는 못합니다.

## 붙이는 법

npm 에는 올리지 않았습니다. GitHub 태그로 받습니다.

**npm 12 이상**은 GitHub 주소로 받는 패키지를 기본으로 막아 `npm install` 전체가 `EALLOWGIT` 으로 실패합니다. `package.json` 과 같은 폴더의 `.npmrc` 에 아래 한 줄을 넣으세요. `package.json` 에 직접 적은 것만 허용하고, 다른 패키지가 끌어오는 깃 주소는 계속 막습니다.

```ini
allow-git=root
```

npm 12.2.3 의 `npm ci` 로 확인했습니다. 아래 `npx github:…` 명령도 똑같이 막힙니다. `package.json` 이 없는 확장이라면 `npx --allow-git=root github:…` 처럼 옵션으로 주면 됩니다. 이것도 npm 12.2.3 에서 확인했습니다.

### 빌드 도구가 있는 확장

빌드 결과 폴더(`dist`)를 그 자리에서 개발용으로 바꿉니다. 이미 크롬에 올려 둔 폴더라면 확장 ID 와 저장된 데이터가 그대로 남습니다.

```json
{
  "scripts": {
    "build": "vite build",
    "postbuild": "ext-dev-reload check dist",
    "build:dev": "npm run build && ext-dev-reload apply dist --name my-extension"
  },
  "devDependencies": {
    "@west-duo/ext-dev-reload": "github:west-duo/ext-dev-reload#v0.1.1"
  }
}
```

소스를 잘못 건드리지 않도록, **git 이 무시하는 폴더만** 그 자리에서 바꿉니다(`dist/` 가 `.gitignore` 에 있어야 합니다).

### 빌드 도구가 없는 확장

소스 폴더는 그대로 두고 사본을 만듭니다. 크롬에는 `dist-dev` 를 「압축해제된 확장 프로그램을 로드합니다」로 올립니다.

```sh
npx github:west-duo/ext-dev-reload#v0.1.1 apply . --name my-extension --out dist-dev
```

폴더가 달라지므로 확장 ID 도 달라지고, 저장된 데이터는 따로 쌓입니다.

### `--out` 이 하는 일

- 다시 실행하면 사본이 소스를 따라갑니다. 지우거나 덮는 것은 앞서 이 도구가 넣은 파일뿐이고, 사본에 따로 둔 파일과 이름이 겹치면 멈춥니다.
- 이 도구가 만들지 않은 폴더와 다른 `--name` 으로 만든 폴더는 덮어쓰지 않습니다.
- 맨 위의 점 폴더(`.git` 등)와 `node_modules` 는 담지 않습니다. 매니페스트가 그 안의 파일을 직접 가리킬 때만 담습니다. 폴더 링크는 담지 않으므로, 링크로 이어진 패키지의 파일을 직접 가리키면 거절합니다.
- 사본 안에 `.gitignore` 가 함께 생겨 git 에 잡히지 않습니다.
- 이미 크롬에 올린 개발용 폴더를 다른 곳의 빌드로 바꿀 때도 씁니다: `ext-dev-reload apply dist --name my-extension --out <올라와 있는 폴더>`

### 처음 한 번은 직접 새로고침

신호를 받는 코드가 그때 처음 올라갑니다. **개발자 모드는 켜 둡니다.** 꺼져 있으면 크롬이 새로고침하면서 확장을 끕니다.

## 쓰는 법

확장이 원래 동작하는 사이트의 탭에서 실행합니다. `apply` 가 이 코드를 확장 이름에 맞춰 찍어 줍니다.

```js
// 1. 새로고침
document.dispatchEvent(new Event('dev-reload:my-extension'))

// 2. 탭을 새로 연 뒤, 지금 올라온 빌드 확인 — apply 가 찍은 「빌드」 값과 같아야 합니다
document.documentElement.getAttribute('data-dev-reload-my-extension')
```

| 값 | 뜻 |
|---|---|
| `2026-01-01T09:00:00.000Z 3de1d0e53a9e` | 올라온 빌드의 시각과 내용 해시 |
| `reloading` | 신호를 보냈습니다. 이 탭은 아직 옛 확장에 붙어 있으니 새로 엽니다 |
| `stale` | 확장이 이미 새로고침돼 이 탭의 신호는 닿지 않습니다. 탭을 새로 연 뒤 다시 보냅니다 |
| 없음 | 개발용 빌드가 아니거나, 확장이 꺼졌거나, 신호를 받는 주소가 아닙니다 |

- **새 탭에서 새 빌드 값을 확인할 때까지, 신호를 보낸 탭은 닫거나 새로고침하지 마세요.** 신호가 확장에 닿기 전에 탭이 사라지면 `reloading` 으로 보였더라도 새로고침되지 않습니다. 새 탭의 값이 그대로면 그 새 탭에서 다시 보냅니다.
- 신호를 받는 주소는 확장의 `content_scripts` 주소와 같습니다. 콘텐츠 스크립트가 없는 확장은 `http://localhost/*` 와 `http://127.0.0.1/*` 입니다. `--match <주소 패턴>` 으로 바꿀 수 있고 여러 번 줄 수 있습니다.
- 확장이 여럿이면 `--name` 이 맞는 것만 새로고침됩니다.
- Claude in Chrome 으로 신호를 보내면 그 호출이 `Cannot access a chrome-extension:// URL of different extension` 오류로 끝날 수 있습니다. 새로 연 탭에서 처음 보낸 신호라면 전달된 것이니, 새 탭을 열어 빌드 값을 확인하세요. 신호를 보낸 탭은 그 도구로 더 읽지 못하고 다음 신호도 전달하지 못합니다. 신호는 매번 새로 연 탭에서 보내고, 새 탭의 값이 그대로면 그 새 탭에서 다시 보냅니다.
- `chrome://extensions` 에는 버전이 `1.2.3-dev (2026-01-01 09:00 UTC)` 로 보입니다.

## 스토어용에 섞이지 않게

```sh
ext-dev-reload check dist
ext-dev-reload check my-extension-1.2.3.zip
```

폴더나 zip 에 덧붙인 파일·코드·매니페스트 항목·`-dev` 표시가 있으면 종료 코드 1 로 끝납니다. 스토어용 빌드 뒤와, 올리기 직전의 zip 에 걸어 두세요. zip 안에 든 다른 zip 까지는 보지 않습니다.

## 더해지는 것

개발용 폴더에만 들어갑니다. `permissions` 와 `host_permissions` 는 바꾸지 않습니다.

- `ext-dev-reload/` 폴더: 신호를 받는 콘텐츠 스크립트와, `chrome.runtime.reload()` 를 부르는 작은 확장 페이지
- `manifest.json`: 위 콘텐츠 스크립트 하나, 그 페이지를 여는 `web_accessible_resources` 하나, `version_name`
- 확장의 `content_security_policy` 에 `frame-ancestors` 가 있으면 개발용에서만 뺍니다. 새로고침을 맡는 페이지가 웹 페이지 안의 보이지 않는 틀로 열리기 때문입니다.

서비스 워커는 건드리지 않습니다. 워커가 깨진 빌드가 올라가도 다음 빌드로 새로고침할 수 있습니다.

신호를 받는 주소의 페이지라면 누구나 개발용 확장을 새로고침시킬 수 있습니다. 할 수 있는 일은 새로고침뿐이지만, 개발용 폴더를 다른 사람에게 나눠 주지는 마세요.

### 크롬이 거절하는 빌드

크롬이 거절하는 빌드를 새로고침하면 확장이 꺼지고, 꺼진 확장은 신호를 받지 못합니다. 그래서 `apply` 가 아래 빌드를 미리 거절합니다. 이때 확장은 앞서 올린 빌드로 계속 돌고 있으니, 고쳐서 다시 빌드하면 됩니다.

- 매니페스트가 가리키는 파일이 빠진 빌드
- 콘텐츠 스크립트(JS·CSS)가 UTF-8 이 아니거나, U+FFFF 처럼 문자가 아닌 코드가 그대로 든 빌드
- `content_scripts`·`web_accessible_resources`·`externally_connectable` 의 주소 패턴이 틀린 빌드
- `version` 이 점으로 이은 숫자 1~4개가 아닌 빌드

크로미움과 Edge에서 주소를 읽는 방식이 일부 다릅니다. `edge:`, `read:`, `chrome-distiller:`는 한쪽에서 쓸 수 있는 형식을 허용합니다. 호스트가 점으로만 된 주소는 Edge에서 확장이 꺼져 차단합니다. 국제화 도메인 등 일부 특수한 주소는 브라우저와 검사 결과가 다를 수 있습니다.

이 밖의 이유로 확장이 꺼졌다면 원인을 고쳐 다시 빌드한 뒤, `chrome://extensions` 에서 그 확장의 새로고침 버튼을 한 번 누르세요. 그 뒤로는 다시 신호로 새로고침할 수 있습니다.

## 확인한 것과 확인하지 못한 것

Windows 의 크로미움과 Edge 에서 확인했습니다: 매니페스트가 바뀐 빌드, 빌드 도구가 없는 확장, 콘텐츠 스크립트가 없는 확장, 서비스 워커가 깨진 빌드, 확장이 여럿일 때, CSP 와 COEP 가 엄격한 페이지, 한 탭에서 신호를 10번 이어 보내기, 빌드와 새로고침을 12번 이어 하기. Windows 의 Chrome 에서는 같은 버전의 확장 하나를 다시 빌드해 새로고침하는 것까지 확인했습니다.

확인하지 못했습니다:

- macOS 와 Linux, Edge 밖의 다른 크로미움 계열 브라우저
- 위 목록에 없는 이유로 크롬이 거절하는 빌드

Firefox 와 Manifest V2 는 지원하지 않습니다.

## 개발

```sh
npm test
```

`test/chromium.mjs` 는 임시 프로필의 크로미움에서 실제 새로고침을 확인합니다. Playwright 가 필요하고, 쓰는 법은 파일 머리에 있습니다.

## English

Reload an unpacked Chrome extension (Manifest V3) by dispatching a DOM event from an ordinary web page — no clicking on `chrome://extensions`. Built for browser automation and coding agents, which usually cannot open `chrome://` pages.

It never touches your source. `apply` adds a few files to a finished extension folder, so it works with any bundler or none:

```sh
# bundled: stamp the git-ignored build output in place
ext-dev-reload apply dist --name my-extension
# no bundler: stamp a copy, then load dist-dev in Chrome
npx github:west-duo/ext-dev-reload#v0.1.1 apply . --name my-extension --out dist-dev
```

npm 12 and later block git dependencies by default (`EALLOWGIT`). Add `allow-git=root` to the `.npmrc` next to your `package.json`; it allows only the ones listed there. Checked with `npm ci` on npm 12.2.3. The `npx github:…` form is blocked too; without a `package.json`, pass the option instead: `npx --allow-git=root github:…` (also checked on npm 12.2.3).

Load the folder once by hand with Developer mode on. Then, on a page matched by your content scripts:

```js
document.dispatchEvent(new Event('dev-reload:my-extension'))
// open a new tab, then read which build is loaded
document.documentElement.getAttribute('data-dev-reload-my-extension')
```

Keep the tab that sent the event open, and do not reload it, until a new tab shows the new build; otherwise the event can be lost.

Chrome turns an extension off when a reload finds a build it rejects, and a disabled extension cannot receive the event. `apply` therefore refuses missing files, content scripts that are not valid UTF-8 (or contain noncharacters such as U+FFFF), malformed match patterns and malformed versions. If the extension is turned off for any other reason, fix the build and press its reload button once on `chrome://extensions`.

`ext-dev-reload check <folder | zip>` exits with 1 if files, code or manifest entries from a development build are left in a store package. Permissions are never changed. With Claude in Chrome, the call that sends the event may end with `Cannot access a chrome-extension:// URL of different extension`. If it was the first event from a freshly opened tab, it was delivered: open a new tab and check the build value. Send every event from a freshly opened tab.

Tested on Chromium and Edge for Windows, and on Chrome for Windows with one extension rebuilt at the same version. CLI messages are in Korean. Maintained by one person in spare time, so not every request can be taken on.

## License

[MIT](LICENSE)
