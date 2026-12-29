#!/usr/bin/env python3
"""图片预处理：裁白边 + 保持原图方向。只用 Pillow，不写题库。"""
import argparse, json, sys
from pathlib import Path
from PIL import Image, ImageChops

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('input'); ap.add_argument('output'); ap.add_argument('--trim',type=int,default=1)
    a=ap.parse_args(); im=Image.open(a.input).convert('RGB')
    if a.trim:
        bg=Image.new('RGB', im.size, (255,255,255))
        diff=ImageChops.difference(im,bg).convert('L').point(lambda v: 255 if v>12 else 0)
        box=diff.getbbox()
        if box: im=im.crop(box)
    im.save(a.output,'PNG')
    print(json.dumps({'ok':True,'width':im.width,'height':im.height}))

if __name__=='__main__': main()
