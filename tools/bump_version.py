"""公開する版の番号を、index.html・js/・sw.js でまとめて上げる。

使い方（リポジトリ直下で）:
  python tools/bump_version.py          番号を1つ上げる
  python tools/bump_version.py --check  番号がそろっているかだけを確かめる

番号がずれると、同じファイルが2回読み込まれて大会データが二重になるため、手では書きかえない。
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SW = ROOT / "sw.js"
PAGES = [ROOT / "index.html", *sorted((ROOT / "js").glob("*.js"))]
SW_VERSION = re.compile(r'(var ASSET_VERSION = ")(\d+)(";)')
REF = re.compile(r'((?:css|js|\.)/[\w-]+\.(?:css|js))(?:\?v=(\d+))?(?=")')


def read(path):
    return path.read_bytes().decode("utf-8")


def refs(path):
    """版を付けるべき参照（自分のcss/js）だけを返す。"""
    text = read(path)
    if path.name == "index.html":
        return REF.findall(text)
    return [
        ref
        for line in re.findall(r'(?:from|import)\s*\(?"[^"]+"', text)
        for ref in REF.findall(line)
    ]


def check(version):
    errors = []
    for path in PAGES:
        for name, found in refs(path):
            if found != version:
                errors.append(f"{path.relative_to(ROOT)}: {name} の版が {found or 'なし'}（sw.js は {version}）")
    sw = read(SW)
    for asset in sorted([*(ROOT / "css").glob("*.css"), *(ROOT / "js").glob("*.js")]):
        name = f"./{asset.parent.name}/{asset.name}"
        if f'"{name}?v=" + ASSET_VERSION' not in sw:
            errors.append(f"sw.js: PRECACHE_PATHS に {name} がない")
    return errors


def main():
    current = SW_VERSION.search(read(SW)).group(2)
    errors = check(current)
    if errors:
        print("\n".join(errors))
        return 1
    if sys.argv[1:] == ["--check"]:
        print(f"OK: 版は {current} でそろっています")
        return 0
    if sys.argv[1:]:
        print(__doc__)
        return 2
    new = str(int(current) + 1)
    for path in PAGES:
        text = read(path)
        path.write_bytes(text.replace(f"?v={current}\"", f"?v={new}\"").encode("utf-8"))
    SW.write_bytes(SW_VERSION.sub(rf"\g<1>{new}\g<3>", read(SW)).encode("utf-8"))
    print(f"{current} → {new}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
