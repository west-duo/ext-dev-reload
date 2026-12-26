// ext-dev-reload:injected — 개발용 빌드에만 들어간다. 스토어 제출본에 있으면 안 된다.
(() => {
  const { attribute, event, build } = __CONFIG__

  // 지금 이 탭에 붙은 빌드. 화면 틀이 <html> 을 다시 쓰는 사이트가 있어 load 뒤에도 한 번 더 적는다.
  let state = build
  const show = () => document.documentElement && document.documentElement.setAttribute(attribute, state)
  show()
  window.addEventListener('load', show)

  document.addEventListener(event, () => {
    // 확장이 이미 새로고침됐으면 이 스크립트는 옛 확장에 붙은 채 남아 신호를 전할 수 없다 — 탭을 새로 열어야 한다.
    if (!chrome.runtime?.id) {
      state = 'stale'
      return show()
    }
    state = 'reloading'
    show()
    // 서비스 워커에 맡기지 않는다 — 워커가 깨진 빌드가 올라가면 다음 새로고침을 받을 곳이 없어진다.
    const frame = document.createElement('iframe')
    frame.style.display = 'none'
    frame.src = chrome.runtime.getURL('ext-dev-reload/page.html')
    document.documentElement.append(frame)
  })
})()
