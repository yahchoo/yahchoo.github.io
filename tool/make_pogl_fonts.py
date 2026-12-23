"""Pogl 빌드에 같이 올리는 글꼴을 만든다: 게임에 나오는 글자만 남긴 woff2 → pogl/fonts/.

    python3 tool/make_pogl_fonts.py      (npm, pip의 fonttools·brotli가 필요)

web/의 HTML·JS에 새 글자가 생기면 tool/make_pogl_build.py가 멈춘다. 그때 다시 돌리고 결과를 커밋한다.
별명처럼 이용자가 쓴 글자 가운데 여기 없는 것은 기기의 기본 글꼴로 나온다.
"""

import io
import subprocess
import tarfile
import tempfile
from pathlib import Path

from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

from make_pogl_build import game_text

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'pogl' / 'fonts'

# (CSS 이름, npm 패키지, 버전, 두께, 언어 묶음)
FONTS = [
    ('Do Hyeon', 'do-hyeon', '5.3.1', [400], ['latin', 'korean']),
    ('IBM Plex Sans KR', 'ibm-plex-sans-kr', '5.3.1', [400, 500, 700], ['latin', 'korean']),
]


def game_chars() -> str:
    chars = {c for c in game_text() if c.isprintable()} | {chr(c) for c in range(0x20, 0x7F)}
    return ''.join(sorted(chars))


def fetch(package: str, version: str, into: Path) -> tarfile.TarFile:
    name = subprocess.run(
        ['npm', 'pack', f'@fontsource/{package}@{version}', '--silent'],
        cwd=into, check=True, capture_output=True, text=True,
    ).stdout.strip().splitlines()[-1]
    return tarfile.open(into / name)


def load(tar: tarfile.TarFile, member: str, chars: str) -> TTFont:
    font = TTFont(io.BytesIO(tar.extractfile(member).read()))
    options = subset.Options()
    options.layout_features = ['*']
    options.drop_tables += ['vhea', 'vmtx']
    subsetter = subset.Subsetter(options)
    subsetter.populate(text=chars)
    subsetter.subset(font)
    font.flavor = None
    return font


def main() -> None:
    chars = game_chars()
    OUT.mkdir(parents=True, exist_ok=True)
    css = []
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        for family, package, version, weights, langs in FONTS:
            with fetch(package, version, tmp) as tar:
                (OUT / f'LICENSE-{package}.txt').write_bytes(tar.extractfile('package/LICENSE').read())
                for weight in weights:
                    parts = []
                    for lang in langs:
                        font = load(tar, f'package/files/{package}-{lang}-{weight}-normal.woff2', chars)
                        path = tmp / f'{package}-{lang}-{weight}.ttf'
                        font.save(path)
                        parts.append(str(path))
                    merged = Merger().merge(parts) if len(parts) > 1 else TTFont(parts[0])
                    merged.flavor = 'woff2'
                    name = f'{package}-{weight}.woff2'
                    merged.save(OUT / name)
                    css.append(
                        f"@font-face{{font-family:'{family}';font-style:normal;font-weight:{weight};"
                        f"font-display:swap;src:url({name}) format('woff2')}}"
                    )
                    print(f'{name}: {(OUT / name).stat().st_size / 1024:.0f}KB')
    (OUT / 'fonts.css').write_text('\n'.join(css) + '\n', encoding='utf-8')
    (OUT / 'chars.txt').write_text(chars, encoding='utf-8')


if __name__ == '__main__':
    main()
