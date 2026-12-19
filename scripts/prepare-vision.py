"""Offline installation from pre-downloaded, pinned MediaPipe artifacts.
Run only during packaging. No pip, runtime downloads, or system installation.
"""
from argparse import ArgumentParser
import hashlib
from pathlib import Path
import platform
import sys
from zipfile import ZipFile

BASE = 'https://storage.googleapis.com/mediapipe-models/'
TASKS = {
    'face_landmarker.task': ('64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
                             BASE+'face_landmarker/face_landmarker/float16/1/face_landmarker.task'),
    'pose_landmarker_lite.task': ('59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
                                  BASE+'pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task'),
}
WHEELS = {
    'linux': ('so','manylinux_2_28_x86_64','4b0941fbbbce41862f13cb1850c4878c13dbc62cd5e81e74880051b7a20ce3b6'),
    'win32': ('dll','win_amd64','438d98977a4e1b0f88070ad16537a328912f847ce9debf236da047b0b483cbfd')
}

def verified(src, sha):
    data = src.read_bytes()
    if hashlib.sha256(data).hexdigest() != sha:
        raise ValueError('Digest mismatch for '+src.name)
    return data

def main():
    parser = ArgumentParser()
    parser.add_argument('cache', type=Path, help='Directory with wheel and both .task files')
    parser.add_argument('--target', type=Path, default=Path(__file__).resolve().parents[1]/'vision-runtime')
    parser.add_argument('--platform', choices=WHEELS, default=sys.platform)
    args = parser.parse_args()
    if platform.machine().lower() not in ('amd64','x86_64'):
        parser.error('x86-64 only')
    ext, osname, wheel_hash = WHEELS[args.platform]
    wheel = args.cache/('mediapipe-0.10.32-py3-none-'+osname+'.whl')
    tasks = {name:verified(args.cache/name,sha) for name,(sha,_) in TASKS.items()}
    verified(wheel,wheel_hash)
    filename = 'libmediapipe.'+ext
    with ZipFile(wheel) as archive:
        tasks[filename] = archive.read('mediapipe/tasks/c/'+filename)
        tasks['LICENSE'] = archive.read('mediapipe-0.10.32.dist-info/licenses/LICENSE')
    dest = args.target
    dest.mkdir(mode=0o750, parents=True, exist_ok=True)
    for name,data in tasks.items():
        output = dest/name
        if output.exists() and not output.is_symlink() and output.read_bytes()==data:
            continue
        with output.open('xb') as f:
            f.write(data)
    print(args.platform,'verified MediaPipe 0.10.32 + face and pose lite v1')

if __name__ == '__main__':
    main()
