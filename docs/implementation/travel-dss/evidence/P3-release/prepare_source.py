"""Prepare the tested byte layout in a clean disposable checkout before building."""
from pathlib import Path
import argparse, hashlib, json, subprocess

def digest(data):
    return hashlib.sha256(data).hexdigest()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--prepare', action='store_true',
                        help='Write exact reviewed line endings in a clean release checkout')
    args = parser.parse_args()
    root = Path(subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip())
    layout = Path(__file__).resolve().with_name('source-layout.json')
    if not layout.is_relative_to(root):
        raise ValueError('Run from the release checkout containing this script')
    if args.prepare:
        dirty = subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=root)
        if dirty:
            raise ValueError('Prepare requires a clean disposable checkout')
    changes = []
    for name, entry in json.loads(layout.read_bytes()).items():
        style, expected = entry[:2]
        path = (root / name).resolve()
        if not path.is_relative_to(root) or path.is_symlink():
            raise ValueError('Unexpected input path')
        data = path.read_bytes()
        if digest(data) == expected:
            continue
        if style not in ('LF','CRLF','MIXED'):
            raise ValueError('Unrecoverable EOL layout: '+name)
        converted = data.replace(b'\r\n', b'\n')
        if style == 'CRLF':
            converted = converted.replace(b'\n', b'\r\n')
        if style == 'MIXED':
            from base64 import b64decode
            from zlib import decompress
            flags = decompress(b64decode(entry[2]))
            lines = converted.split(b'\n')
            converted = b''.join(line+(b'\r\n' if flags[i//8] & (1<<(i%8)) else b'\n')
                                 for i,line in enumerate(lines[:-1])) + lines[-1]
        if digest(converted) != expected:
            raise ValueError('Changed content: '+name)
        changes.append((path, converted))
    if changes and not args.prepare:
        raise ValueError(f'{len(changes)} text inputs need --prepare on a clean disposable checkout')
    for path, converted in changes:
        path.write_bytes(converted)
    if changes:
        # Refresh the disposable index. The normalized Git tree must remain byte-identical.
        subprocess.run(['git','-c','core.safecrlf=false','add','-u'], cwd=root, check=True)
        subprocess.run(['git','diff','--cached','--quiet','HEAD'], cwd=root, check=True)
    print(f'Verified release source layout; {len(changes)} text files restored')

if __name__ == '__main__':
    main()
