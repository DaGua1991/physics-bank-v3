"""把一张图按最长边缩小（Pillow 实现）。

为什么要有它：原来"图片缩小"只走 macOS 的 `sips`，非 macOS 直接跳过（`sips-unavailable`），
于是 Windows 上大图不会被压小。这个脚本用 Pillow 做同样的事：跨平台，Windows 上只要装了
Python + Pillow 就生效（Pillow 本来就是版面分析那条链的依赖）。

用法：python shrink_image.py <输入> <输出> <最长边像素>
退出码：0 成功；2 没有 Pillow；3 打不开图；其它为异常。
"""
import sys


def main() -> int:
    if len(sys.argv) < 4:
        print('usage: shrink_image.py <in> <out> <max_edge>', file=sys.stderr)
        return 1
    source, target, max_edge = sys.argv[1], sys.argv[2], int(sys.argv[3])
    try:
        from PIL import Image
    except Exception:
        print('pillow-missing', file=sys.stderr)
        return 2
    try:
        image = Image.open(source)
    except Exception as error:
        print(f'open-failed: {error}', file=sys.stderr)
        return 3
    try:
        image = image.convert('RGB') if image.mode not in ('RGB', 'RGBA') else image
        image.thumbnail((max_edge, max_edge))          # 只缩不放，保持长宽比
        if target.lower().endswith(('.jpg', '.jpeg')):
            image.convert('RGB').save(target, quality=88, optimize=True)
        else:
            image.save(target, optimize=True)
    except Exception as error:
        print(f'save-failed: {error}', file=sys.stderr)
        return 4
    return 0


if __name__ == '__main__':
    sys.exit(main())
