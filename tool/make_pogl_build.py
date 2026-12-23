"""web/ → build/pogl : Pogl(pogl.com)에 올릴 폴더를 만든다.

    python3 tool/make_pogl_build.py [출력 폴더]

- js/config.js: POGL = true, 서버는 운영 주소, 구글 로그인·광고 없음
- js/ads.js, js/openapp.js: 아무것도 하지 않는 파일로 바꾼다 (광고 코드, "앱으로 열기"를 싣지 않는다)
- index.html: <html data-pogl-room="auto">, 외부 글꼴 대신 fonts/, og 태그·약관 링크·광고 자리 제거, pogl-ready.js 연결
- 사이트 전용 파일(terms·privacy·diag·CNAME·app-ads·og.png·apple-touch-icon)은 넣지 않는다
- pogl/pogl.json, pogl/pogl-ready.js, pogl/fonts/ 복사
- 서버 주소와 포코 아이콘 말고 다른 https 주소가 남거나, 상대 경로 import가 끊기면 실패한다
"""

import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / 'web'
POGL = ROOT / 'pogl'

API_BASE = 'https://api.ohsangplay.com/yahchoo'  # .github/workflows/ci.yml의 웹 배포와 같은 주소
ALLOWED_URLS = {API_BASE, 'https://api.ohsangplay.com', 'https://pogl.com/brand/poco.svg'}  # 둘째는 index.html의 preconnect

# web/에서 가져오는 파일은 이것뿐 (js/의 새 파일은 자동으로 들어간다)
COPY = ['index.html', 'favicon.svg', 'css/style.css']

STUBS = {
    'js/ads.js': (
        '// Pogl 빌드에는 광고가 없다\n'
        'export function fillAds() {}\n'
        'export function startNativeAds() {}\n'
        'export function rewardedAvailable() { return false; }\n'
        'export function prepareRewarded() { return Promise.reject(new Error()); }\n'
        'export function watchRewarded() { return Promise.resolve(false); }\n'
    ),
    'js/openapp.js': '// Pogl 빌드에서는 앱을 부르지 않는다\nexport function offerApp() {}\n',
}

# Pogl에서는 쓰지 않는 코드에 들어 있는 바깥 주소 (파일, 원래 글자, 바꿀 글자, 개수)
REPLACE = [
    ('js/account.js', "'https://accounts.google.com/gsi/client'", "''", 1),
    ('js/account.js', "'https://yahchoo.ohsangplay.com'", "''", 1),
    ('js/app.js', "'https://yahchoo.ohsangplay.com/'", "location.href", 1),
    ('js/native.js', "'https://yahchoo.ohsangplay.com'", "location.origin", 1),
]


def replace_once(html: str, pattern: str, new: str) -> str:
    html, n = re.subn(pattern, lambda _: new, html)
    if n != 1:
        sys.exit(f'index.html에서 {pattern!r}를 한 번 찾아야 하는데 {n}번이에요')
    return html


def remove_all(html: str, pattern: str) -> str:
    html, n = re.subn(pattern, '', html, flags=re.S)
    if not n:
        sys.exit(f'index.html에서 {pattern!r}를 찾지 못했어요')
    return html


def game_text() -> str:
    """화면에 나올 수 있는 글자가 들어 있는 소스 (글꼴을 만들 때와 검사할 때 같이 쓴다)"""
    files = [WEB / 'index.html', *sorted((WEB / 'js').glob('*.js')), ROOT / 'pogl' / 'pogl-ready.js']
    return ''.join(f.read_text(encoding='utf-8') for f in files)


def build_index() -> str:
    html = (WEB / 'index.html').read_text(encoding='utf-8')
    html = replace_once(html, r'<html lang="ko">', '<html lang="ko" data-pogl-room="auto" class="pogl">')
    html = remove_all(html, r' *<!-- 공유 미리보기[^>]*-->\n')
    html = remove_all(html, r' *<meta (?:property="og:|name="twitter:)[^>]*>\n')
    html = replace_once(html, r' *<link rel="apple-touch-icon"[^>]*>\n', '')
    html = replace_once(html, r' *<link rel="canonical"[^>]*>\n', '')
    html = replace_once(html, r' *<link rel="preconnect" href="https://fonts\.googleapis\.com">\n', '')
    html = replace_once(html, r' *<link rel="preconnect" href="https://fonts\.gstatic\.com" crossorigin>\n', '')
    html = replace_once(html, r'<link href="https://fonts\.googleapis\.com/[^"]*" rel="stylesheet">', '<link rel="stylesheet" href="fonts/fonts.css">')
    html = replace_once(html, r' *<p class="home-foot">.*</p>\n', '')
    html = replace_once(html, r' *<p class="login-note">.*</p>\n', '')
    html = remove_all(html, r' *<aside class="ad-slot[^>]*>.*?</aside>\n')
    html = remove_all(html, r' *<!-- 앱\(iOS\) 처음 실행[^>]*-->\n *<div class="overlay" id="att" hidden>.*?\n  </div>\n')
    return replace_once(html, r'</body>', '<script src="pogl-ready.js"></script>\n</body>')


def check(out: Path) -> None:
    for path in sorted(out.rglob('*')):
        if path.suffix not in ('.html', '.js', '.css', '.json', '.svg'):
            continue
        text = path.read_text(encoding='utf-8')
        # 설명(// 주석)에 적은 주소는 빼고 본다. SVG의 http://www.w3.org는 이름일 뿐이라 https·wss·//만 본다
        code = re.sub(r'^\s*(?://|\*|/\*\*).*$', '', text, flags=re.M)
        code = re.sub(r'\s//\s.*$', '', code, flags=re.M)
        urls = re.findall(r'(?:https|wss):\\?/\\?/[^\s\'"`)<]*', code)
        urls += re.findall(r'(?:src|href)=["\']//[^"\']*', code)
        bad = [u for u in urls if u not in ALLOWED_URLS]
        if bad:
            sys.exit(f'{path.relative_to(out)}에 외부 주소가 남았어요: {bad}')
        # ES 모듈은 상대 경로로 모두 불러와져야 한다
        if path.suffix == '.js':
            for spec in re.findall(r'^(?:import|export)\b[^;]*?from\s*[\'"]([^\'"]+)[\'"]', text, re.M):
                if not spec.startswith('.') or not (path.parent / spec).is_file():
                    sys.exit(f'{path.relative_to(out)}의 import를 찾을 수 없어요: {spec}')


def main(out: Path) -> None:
    known = set((POGL / 'fonts' / 'chars.txt').read_text(encoding='utf-8'))
    missing = sorted({c for c in game_text() if c.isprintable()} - known)
    if missing:
        sys.exit(f'글꼴에 없는 새 글자가 있어요: {"".join(missing)}\npython3 tool/make_pogl_fonts.py를 다시 돌려 주세요')

    html = build_index()
    shutil.rmtree(out, ignore_errors=True)
    (out / 'js').mkdir(parents=True)
    (out / 'css').mkdir()
    for name in COPY:
        shutil.copy(WEB / name, out / name)
    (out / 'index.html').write_text(html, encoding='utf-8')
    for path in (WEB / 'js').glob('*.js'):
        shutil.copy(path, out / 'js' / path.name)
    (out / 'js' / 'config.js').write_text(
        '// Pogl 빌드용 (tool/make_pogl_build.py가 만든다)\n'
        f'export const API_BASE = {json.dumps(API_BASE)};\n'
        "export const GOOGLE_CLIENT_ID = '';\n"
        "export const ADSENSE_CLIENT = '';\n"
        'export const ADSENSE_SLOTS = {};\n'
        'export const POGL = true;\n',
        encoding='utf-8',
    )
    for name, text in STUBS.items():
        (out / name).write_text(text, encoding='utf-8')
    for name, old, new, count in REPLACE:
        text = (out / name).read_text(encoding='utf-8')
        if text.count(old) != count:
            sys.exit(f'{name}에서 {old}를 {count}번 찾아야 하는데 {text.count(old)}번이에요')
        (out / name).write_text(text.replace(old, new), encoding='utf-8')
    shutil.copy(POGL / 'pogl.json', out / 'pogl.json')
    shutil.copy(POGL / 'pogl-ready.js', out / 'pogl-ready.js')
    shutil.copytree(POGL / 'fonts', out / 'fonts', ignore=shutil.ignore_patterns('chars.txt'))

    check(out)
    files = [p for p in out.rglob('*') if p.is_file()]
    total = sum(p.stat().st_size for p in files)
    print(f'Pogl 빌드: 파일 {len(files)}개, {total / 1024:.0f}KB → {out}')


if __name__ == '__main__':
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'build' / 'pogl')
