# -*- coding: utf-8 -*-
"""按时间均匀抽帧，供视觉大模型（豆包）理解参考视频的动作与镜头。

用法: python extract_frames.py <video> <outdir> <count> [maxSide]
输出: 单行 JSON {"ok": true, "frames": [{"file": "...", "t": 0.0}, ...]}
"""
import sys
import os
import json
import subprocess

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


def main():
    video, outdir = sys.argv[1], sys.argv[2]
    count = max(1, min(12, int(sys.argv[3]) if len(sys.argv) > 3 else 6))
    max_side = int(sys.argv[4]) if len(sys.argv) > 4 else 640
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        ffmpeg = 'ffmpeg'
    os.makedirs(outdir, exist_ok=True)

    dur = None
    try:
        p = subprocess.run([ffmpeg, '-hide_banner', '-i', video], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=20)
        txt = (p.stderr or '') + '\n' + (p.stdout or '')
        import re
        m = re.search(r'Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)', txt)
        if m:
            dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    except Exception:
        pass
    if not dur or dur <= 0:
        dur = 4.0

    frames = []
    for i in range(count):
        t = round(dur * (i + 0.5) / count, 3)
        out = os.path.join(outdir, f'f{i:02d}.jpg')
        try:
            subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-ss', f'{t:.3f}', '-i', video,
                            '-frames:v', '1', '-q:v', '3', out], capture_output=True, timeout=30)
        except Exception:
            pass
        if not os.path.isfile(out):
            continue
        try:
            from PIL import Image
            im = Image.open(out).convert('RGB')
            w, h = im.size
            scale = min(1.0, max_side / float(max(w, h) or 1))
            if scale < 1.0:
                im = im.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.LANCZOS)
            im.save(out, format='JPEG', quality=80)
        except Exception:
            pass
        frames.append({'file': out, 't': t})
    print(json.dumps({'ok': bool(frames), 'duration': dur, 'frames': frames}, ensure_ascii=False))


if __name__ == '__main__':
    main()
