# -*- coding: utf-8 -*-
"""参考素材画像分析：图片类型识别 + 视频时长/规格探测。

用法: python analyze_assets.py <input.json>
输入 JSON: {"images": [{"file": "...", "url": "...", "name": "..."}], "video": {"file": "...", "url": "...", "name": "..."}, "vision": {...}}
输出: 单行 JSON 到 stdout
"""
import sys
import os
import re
import io
import json
import math
import base64
import colorsys
import subprocess
from collections import Counter

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

from PIL import Image, ImageStat, ImageFilter, ImageOps

KEYWORDS = {
    "羽绒服": ["羽绒服", "羽绒", "down", "puffer", "面包服"],
    "外套/大衣": ["外套", "大衣", "风衣", "夹克", "西装", "冲锋衣", "coat", "jacket", "blazer"],
    "上装/T恤/针织": ["上衣", "毛衣", "针织", "卫衣", "衬衫", "t恤", "打底", "sweater", "shirt", "hoodie"],
    "裤装": ["裤子", "牛仔裤", "阔腿裤", "工装裤", "西裤", "半裙", "pants", "jeans", "trousers"],
    "裙装": ["连衣裙", "半身裙", "长裙", "短裙", "dress", "skirt"],
    "鞋靴": ["鞋", "靴", "运动鞋", "高跟", "sneaker", "boots", "shoes"],
    "包袋/配饰": ["包", "背包", "手提", "项链", "帽子", "围巾", "腰带", "bag", "hat", "necklace"],
    "人物/模特": ["模特", "人物", "人像", "全身", "半身", "模特图", "街拍", "lookbook", "model", "portrait", "佑佑", "淘淘", "小睿"],
    "男装": ["男装", "男士", "男款", "men", "boy"],
    "女装": ["女装", "女士", "女款", "women", "girl"],
    "童装": ["童装", "儿童", "宝宝", "亲子", "kids", "child"],
    "商品/静物": ["商品", "静物", "白底", "详情页", "主图", "平铺", "product", "flatlay"],
    "场景/背景": ["场景", "背景", "环境", "街景", "室内", "海边", "山林", "民宿", "scene", "background"],
    "细节/面料": ["细节", "面料", "特写", "纹理", "logo", "刺绣", "detail", "fabric", "closeup"],
}

COLOR_NAMES = [
    (0, "红色"), (15, "橙红"), (30, "橙黄"), (45, "黄色"), (65, "黄绿"),
    (90, "绿色"), (150, "青绿"), (180, "青色"), (210, "蓝色"), (250, "蓝紫"),
    (280, "紫色"), (310, "品红"), (345, "红色"),
]


def color_name(r, g, b):
    h, s, v = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
    if v < 0.16:
        return "黑色"
    if s < 0.13:
        return "白色" if v > 0.78 else ("浅灰" if v > 0.45 else "深灰")
    deg = h * 360
    name = "红色"
    for th, nm in COLOR_NAMES:
        if deg >= th:
            name = nm
    return name


def hex_of(rgb):
    return "#{:02X}{:02X}{:02X}".format(int(rgb[0]), int(rgb[1]), int(rgb[2]))


def dhash(img, size=9):
    g = img.convert('L').resize((size + 1, size), Image.Resampling.LANCZOS)
    px = list(g.getdata())
    bits = 0
    for y in range(size):
        for x in range(size):
            bits = (bits << 1) | (1 if px[y * (size + 1) + x] > px[y * (size + 1) + x + 1] else 0)
    return bits


def hamming(a, b):
    return bin(a ^ b).count('1')


def aspect_label(w, h):
    r = w / float(h) if h else 1
    presets = [(9/16, "9:16 竖幅"), (3/4, "3:4 竖幅"), (2/3, "2:3 竖幅"),
               (4/5, "4:5 竖幅"), (1, "1:1 方幅"), (4/3, "4:3 横幅"),
               (3/2, "3:2 横幅"), (16/9, "16:9 横幅"), (21/9, "21:9 宽幅")]
    best = min(presets, key=lambda p: abs(math.log(r / p[0])))
    if abs(math.log(r / best[0])) < 0.14:
        return best[1]
    return ("竖幅" if r < 0.92 else ("横幅" if r > 1.08 else "方幅")) + f"（{r:.2f}:1）"


def analyze_image(path, url=None, name=None, vision=None):
    name = name or os.path.basename(path)
    im = Image.open(path)
    im = ImageOps.exif_transpose(im)
    w, h = im.size
    small = im.convert('RGB').resize((256, 256), Image.Resampling.LANCZOS)
    pixels = list(small.getdata())

    # 亮度/对比度/饱和度/色温/肤色占比
    r_sum = g_sum = b_sum = 0
    sat_sum = 0.0
    val_sum = 0.0
    skin = 0
    hist = Counter()
    for idx, (r, g, b) in enumerate(pixels):
        r_sum += r; g_sum += g; b_sum += b
        hh, ss, vv = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
        sat_sum += ss; val_sum += vv
        deg = hh * 360
        if 0 <= deg <= 28 or deg >= 340:
            if 0.08 <= ss <= 0.65 and 0.35 <= vv <= 0.95:
                skin += 1
        # 量化主色
        hist[(r // 32, g // 32, b // 32)] += 1
    n = len(pixels)
    mr, mg, mb = r_sum / n, g_sum / n, b_sum / n
    brightness = val_sum / n
    saturation = sat_sum / n
    skin_ratio = skin / n
    warmth = "暖调" if mr - mb > 8 else ("冷调" if mb - mr > 8 else "中性色调")
    light = "明亮" if brightness > 0.62 else ("暗调" if brightness < 0.34 else "适中亮度")
    sat_label = "高饱和" if saturation > 0.48 else ("低饱和/素雅" if saturation < 0.22 else "色彩适中")

    top_colors = []
    for (rq, gq, bq), cnt in hist.most_common(3):
        rgb = (rq * 32 + 16, gq * 32 + 16, bq * 32 + 16)
        top_colors.append({"hex": hex_of(rgb), "name": color_name(*rgb), "ratio": round(cnt / n, 3)})
    dominant = top_colors[0]["name"] if top_colors else "中性色"

    # 边缘密度与主体突出度
    edges = small.convert('L').filter(ImageFilter.FIND_EDGES)
    edge_density = sum(edges.getdata()) / (n * 255.0)
    center = small.crop((64, 48, 192, 208))
    border = Image.new('RGB', (256, 256))
    border.paste(small.crop((0, 0, 256, 48)), (0, 0))
    border.paste(small.crop((0, 208, 256, 256)), (0, 208))
    border.paste(small.crop((0, 48, 48, 208)), (0, 48))
    border.paste(small.crop((208, 48, 256, 208)), (208, 48))
    c_stat = ImageStat.Stat(center)
    b_stat = ImageStat.Stat(border)
    c_contrast = sum(c_stat.stddev) / 3
    b_contrast = sum(b_stat.stddev) / 3
    center_focus = round(c_contrast / max(b_contrast, 1.0), 2)

    # 文件名关键词
    fname_hits = [k for k, words in KEYWORDS.items() if any(w in name.lower() for w in words)]

    ratio = w / float(h) if h else 1
    composition = aspect_label(w, h)
    orient = "竖幅" if ratio < 0.92 else ("横幅" if ratio > 1.08 else "方幅")

    # 类型判定：文件名语义优先，其次画面构图与肤色/纹理特征
    has_person = ('人物/模特' in fname_hits) or ('女装' in fname_hits) or ('男装' in fname_hits) or ('童装' in fname_hits) or (skin_ratio > 0.045)
    has_scene = '场景/背景' in fname_hits
    has_detail = ('细节/面料' in fname_hits) or ('商品/静物' in fname_hits)
    apparel_hits = [k for k in fname_hits if k in ('羽绒服', '外套/大衣', '上装/T恤/针织', '裤装', '裙装', '鞋靴', '包袋/配饰')]
    tags = []
    if has_person:
        tags.append(f"{orient}人像/穿搭展示图" + (f"（{apparel_hits[0]}）" if apparel_hits else ""))
    elif has_scene or (orient == "横幅" and center_focus < 1.25 and not has_detail):
        tags.append("横幅场景/氛围背景图" if orient == "横幅" else "场景/氛围背景图")
    elif has_detail or ('商品/静物' in fname_hits):
        tags.append(f"{orient}服装/商品细节图" + (f"（{apparel_hits[0]}）" if apparel_hits else ""))
    elif apparel_hits:
        tags.append(f"{orient}服装/商品图（{apparel_hits[0]}）")
    elif orient == "竖幅" and center_focus > 1.15:
        tags.append("竖幅主体展示图")
    elif orient == "方幅" and edge_density > 0.09:
        tags.append("方幅商品/静物图")
    elif edge_density > 0.12:
        tags.append("高细节纹理图")
    else:
        tags.append("通用参考图")
    if skin_ratio > 0.12:
        tags.append("含人物肤色区域")
    if fname_hits:
        tags.append("文件名提及：" + "、".join(fname_hits[:4]))

    # 角色建议
    if has_detail or any(k in tags[0] for k in ("细节", "纹理")):
        role = "服装/面料细节参考"
    elif '商品/静物' in fname_hits or any(k in tags[0] for k in ("商品", "静物")):
        role = "商品主体参考"
    elif has_scene or "场景" in tags[0] or "背景" in tags[0]:
        role = "场景氛围参考"
    elif has_person or orient == "竖幅":
        role = "主体形象/穿搭参考"
    else:
        role = "辅助视觉参考"

    # 复刻素材用途分类：上身图 / 人物大头照 / 服装平铺图 / 场景背景 / 其他
    name_l = name.lower()
    PORTRAIT_HINTS = ["大头", "头像", "脸部", "人脸", "肖像", "portrait", "head", "face", "avatar"]
    UPPER_HINTS = ["上身", "模特", "穿搭", "全身", "试穿", "lookbook", "model", "fullbody", "full_body"]
    FLAT_HINTS = ["平铺", "flatlay", "flat", "静物", "商品", "单品", "product", "sku", "衣服", "服装图"]
    SCENE_HINTS = ["场景", "背景", "环境", "街景", "室内", "scene", "background"]
    if any(k in name_l for k in PORTRAIT_HINTS) or (skin_ratio > 0.085 and center_focus > 1.25) or (skin_ratio > 0.10 and orient != "横幅"):
        usage = "portrait"
    elif any(k in name_l for k in FLAT_HINTS) or ('商品/静物' in fname_hits) or ('细节/面料' in fname_hits) or (skin_ratio < 0.03 and edge_density > 0.055 and orient in ("方幅", "竖幅")):
        usage = "flatlay"
    elif any(k in name_l for k in UPPER_HINTS) or has_person:
        usage = "upper"
    elif any(k in name_l for k in SCENE_HINTS) or has_scene:
        usage = "scene"
    else:
        usage = "other"
    USAGE_LABELS = {"upper": "上身图/穿搭图", "portrait": "人物大头照", "flatlay": "服装平铺图", "scene": "场景/背景参考", "other": "其他参考图"}
    usage_label = USAGE_LABELS.get(usage, "其他参考图")

    result = {
        "file": path,
        "url": url,
        "name": name,
        "width": w,
        "height": h,
        "composition": composition,
        "orientation": orient,
        "brightness": round(brightness, 3),
        "saturation": round(saturation, 3),
        "edgeDensity": round(edge_density, 3),
        "skinRatio": round(skin_ratio, 3),
        "centerFocus": center_focus,
        "tone": f"{warmth} · {light} · {sat_label}（主色 {dominant}）",
        "palette": top_colors,
        "keywords": fname_hits,
        "type": tags[0],
        "tags": tags,
        "role": role,
        "usage": usage,
        "usageLabel": usage_label,
        "dhash": dhash(small),
    }

    # 可选视觉大模型语义识别（OpenAI 兼容 /chat/completions）
    if vision and vision.get("enabled") and vision.get("baseUrl") and vision.get("apiKey") and vision.get("model"):
        try:
            buf = io.BytesIO()
            im.convert('RGB').resize((512, 512), Image.Resampling.LANCZOS).save(buf, format='JPEG', quality=80)
            b64 = base64.b64encode(buf.getvalue()).decode('ascii')
            payload = {
                "model": vision["model"],
                "messages": [
                    {"role": "system", "content": "你是电商视频素材分析助手。只输出 JSON，字段：type(图片类型，如竖幅全身人物穿搭图/商品静物图/场景氛围图/服装细节图)、subject(主体与服装描述)、scene(场景)、style(风格与光线)、role(在视频复刻中的角色)。"},
                    {"role": "user", "content": [
                        {"type": "text", "text": "分析这张参考图片的内容类型与视觉要素，输出 JSON。"},
                        {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + b64}}
                    ]}
                ],
                "temperature": 0.2,
            }
            import urllib.request
            req = urllib.request.Request(
                vision["baseUrl"].rstrip('/') + '/chat/completions',
                data=json.dumps(payload).encode('utf-8'),
                headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + vision["apiKey"]},
                method='POST')
            with urllib.request.urlopen(req, timeout=25) as resp:
                body = json.loads(resp.read().decode('utf-8'))
            content = body["choices"][0]["message"]["content"]
            m = re.search(r'\{[\s\S]*\}', content)
            if m:
                v = json.loads(m.group(0))
                result["vision"] = v
                if v.get("type"):
                    result["type"] = str(v["type"])
                if v.get("subject"):
                    result["subject"] = str(v["subject"])
                if v.get("scene"):
                    result["scene"] = str(v["scene"])
                if v.get("style"):
                    result["style"] = str(v["style"])
                if v.get("role"):
                    result["role"] = str(v["role"])
                result["analysisSource"] = "vision"
        except Exception as e:
            result["analysisSource"] = "local"
            result["visionError"] = str(e)[:200]
    else:
        result["analysisSource"] = "local"

    return result


def probe_video(path, url=None, name=None):
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        ffmpeg = 'ffmpeg'
    info = {"file": path, "url": url, "name": name or os.path.basename(path), "duration": None, "width": None, "height": None, "fps": None}
    try:
        p = subprocess.run([ffmpeg, '-hide_banner', '-i', path], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=20)
        text = (p.stderr or '') + '\n' + (p.stdout or '')
        dm = re.search(r'Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)', text)
        if dm:
            info["duration"] = round(int(dm.group(1)) * 3600 + int(dm.group(2)) * 60 + float(dm.group(3)), 2)
        vm = re.search(r'Video:.*?,\s*(\d{2,5})x(\d{2,5})', text)
        if vm:
            info["width"], info["height"] = int(vm.group(1)), int(vm.group(2))
            info["ratio"] = aspect_label(info["width"], info["height"])
        fm = re.search(r'(\d+(?:\.\d+)?)\s*fps', text)
        if fm:
            info["fps"] = float(fm.group(1))
    except Exception as e:
        info["error"] = str(e)[:200]
    return info


def main():
    inp = json.loads(open(sys.argv[1], encoding='utf-8').read())
    vision = inp.get('vision')
    images = []
    for item in inp.get('images') or []:
        p = item.get('file') or item.get('path')
        if p and os.path.isfile(p):
            try:
                images.append(analyze_image(p, item.get('url'), item.get('name'), vision))
            except Exception as e:
                images.append({"file": p, "url": item.get('url'), "name": item.get('name'), "error": str(e)[:200]})
    video = None
    vitem = inp.get('video')
    if vitem and (vitem.get('file') or vitem.get('path')):
        video = probe_video(vitem.get('file') or vitem.get('path'), vitem.get('url'), vitem.get('name'))

    # 同系列分组（基于感知哈希）
    groups = []
    for img in images:
        if img.get('error') or img.get('dhash') is None:
            continue
        placed = False
        for g in groups:
            if hamming(g['hash'], img['dhash']) <= 9:
                g['items'].append(img)
                placed = True
                break
        if not placed:
            groups.append({'hash': img['dhash'], 'items': [img]})
    for img in images:
        img.pop('dhash', None)
    groups = [{'index': i + 1, 'count': len(g['items']), 'type': g['items'][0]['type'],
               'names': [x['name'] for x in g['items']]} for i, g in enumerate(groups)]

    type_counter = Counter(x['type'] for x in images if not x.get('error'))
    role_counter = Counter(x['role'] for x in images if not x.get('error'))
    tone_counter = Counter(x['tone'].split(' · ')[0] for x in images if x.get('tone'))
    light_counter = Counter(x['tone'].split(' · ')[1] for x in images if x.get('tone') and ' · ' in x['tone'])
    dominant_type = type_counter.most_common(1)[0][0] if type_counter else '无'
    dominant_warmth = tone_counter.most_common(1)[0][0] if tone_counter else '中性色调'
    dominant_light = light_counter.most_common(1)[0][0] if light_counter else '适中亮度'
    keywords = []
    for img in images:
        for k in img.get('keywords', []):
            if k not in keywords:
                keywords.append(k)
    subjects = []
    for img in images:
        s = img.get('subject') or img.get('vision', {}).get('subject')
        if s and s not in subjects:
            subjects.append(s)
    scenes = []
    for img in images:
        s = img.get('scene') or img.get('vision', {}).get('scene')
        if s and s not in scenes:
            scenes.append(s)

    usage_counter = Counter(x.get('usage') for x in images if not x.get('error') and x.get('usage'))
    if usage_counter.get('upper'):
        plan = 'upper'
        plan_desc = '直接使用上身图（人物+目标穿搭）作为替换主体与服装参考'
    elif usage_counter.get('portrait') and usage_counter.get('flatlay'):
        plan = 'portrait_flatlay'
        plan_desc = '人物大头照用于确定五官、发型与人物形象，服装平铺图用于确定服装款式、颜色与细节'
    elif usage_counter.get('portrait'):
        plan = 'portrait_only'
        plan_desc = '使用人物大头照确定人物形象，服装按用户要求描述'
    elif usage_counter.get('flatlay'):
        plan = 'flatlay_only'
        plan_desc = '使用服装平铺图确定服装款式与细节，人物按用户要求描述'
    else:
        plan = 'other'
        plan_desc = '使用参考图片作为主体与视觉参考'

    summary = {
        'count': len(images),
        'validCount': sum(1 for x in images if not x.get('error')),
        'dominantType': dominant_type,
        'typeDistribution': dict(type_counter),
        'roleDistribution': dict(role_counter),
        'usageDistribution': dict(usage_counter),
        'usageLabels': {k: {'upper': '上身图/穿搭图', 'portrait': '人物大头照', 'flatlay': '服装平铺图', 'scene': '场景/背景参考', 'other': '其他参考图'}.get(k, k) for k in usage_counter},
        'plan': plan,
        'planDesc': plan_desc,
        'tone': f'{dominant_warmth} · {dominant_light}',
        'keywords': keywords[:12],
        'groups': groups,
        'subjects': subjects[:5],
        'scenes': scenes[:5],
        'videoDuration': video.get('duration') if video else None,
        'videoRatio': video.get('ratio') if video else None,
    }
    print(json.dumps({'ok': True, 'images': images, 'video': video, 'summary': summary}, ensure_ascii=False))


if __name__ == '__main__':
    main()
