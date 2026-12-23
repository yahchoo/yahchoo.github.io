// Pogl 빌드 전용 (tool/make_pogl_build.py가 index.html 끝에 연결한다).
// 처음 보이는 화면(홈·대기실)이 눌리면 알리고, 게임 화면을 플레이 영역으로 등록한 뒤
// 주사위를 굴릴 수 있게 되면 "플레이 가능"을 알린다.
(function () {
  function ready() {
    var perf = window.pogl && window.pogl.performance;
    if (!perf) return;
    var game = document.getElementById('game');
    var roll = document.getElementById('roll-btn');
    var registered = false;
    var played = false;
    var observer = new MutationObserver(check);
    function check() {
      if (played || game.hidden) return;
      try {
        if (!registered) {
          registered = true;
          perf.registerSurface(game, { kind: 'dom', primary: true });
        }
        // 관전자에게는 굴리기 버튼 대신 응원 버튼이 나온다
        if (roll.disabled && !roll.hidden) return;
        played = true;
        observer.disconnect();
        perf.reportPlayable();
      } catch (e) {
        console.warn('pogl ready 실패', e);
      }
    }
    try {
      var first = document.querySelector('#home:not([hidden]) .home-actions, #lobby:not([hidden]) .panel, #online:not([hidden]) .panel');
      if (first && perf.reportInteractive) perf.reportInteractive(first);
    } catch (e) {
      console.warn('pogl ready 실패', e);
    }
    observer.observe(game, { attributes: true, attributeFilter: ['hidden'] });
    observer.observe(roll, { attributes: true, attributeFilter: ['disabled', 'hidden'] });
    check();
  }
  // 모듈 스크립트(js/app.js)가 첫 화면을 그린 다음에
  window.addEventListener('load', function () {
    requestAnimationFrame(function () { requestAnimationFrame(ready); });
  });
})();
