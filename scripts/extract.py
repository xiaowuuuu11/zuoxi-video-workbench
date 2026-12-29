"""安全解压更新包：防止路径穿越，忽略 macOS 元数据。"""
import os
import sys
import zipfile

def main():
    if len(sys.argv) < 3:
        print('usage: extract.py <zip_path> <dest_dir> [filter_prefix]')
        sys.exit(1)
    zip_path, dest = sys.argv[1], sys.argv[2]
    prefix = sys.argv[3] if len(sys.argv) > 3 else ''
    dest_abs = os.path.abspath(dest)
    os.makedirs(dest_abs, exist_ok=True)
    count = 0
    with zipfile.ZipFile(zip_path, 'r') as zf:
        for info in zf.infolist():
            name = info.filename.replace('\\', '/')
            if name.startswith('__MACOSX/') or '/._' in name or name.endswith('.DS_Store'):
                continue
            if prefix and not name.startswith(prefix):
                continue
            target = os.path.abspath(os.path.join(dest_abs, *name.split('/')))
            if target != dest_abs and not target.startswith(dest_abs + os.sep):
                raise RuntimeError('unsafe path in zip: ' + name)
            if info.is_dir():
                os.makedirs(target, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info) as src, open(target, 'wb') as dst:
                while True:
                    chunk = src.read(1024 * 1024)
                    if not chunk:
                        break
                    dst.write(chunk)
            count += 1
    print('extracted', count, 'files')

if __name__ == '__main__':
    main()
