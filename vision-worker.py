"""Pinned MediaPipe Tasks C API v0.10.32. Consume bounded RGB PPM frames.
No video paths, audio, accounts, credentials or network services are needed.
Only geometric observations leave this short-lived subprocess.
"""
from contextlib import ExitStack, contextmanager
import ctypes as c
import json
import math
import os
from pathlib import Path
import sys

Ptr, Handle, UInt, Float, Bool = c.POINTER, c.c_void_p, c.c_uint32, c.c_float, c.c_bool

# Matching the ABI of the pinned wheel avoids loading the optional Python
# application stack (OpenCV, plotting, audio, etc.) into a small service.
class Base(c.Structure):
    _fields_ = [('buffer',c.c_char_p),('size',c.c_uint),('path',c.c_char_p),('delegate',c.c_int)]

class Point(c.Structure):
    _fields_ = [('x',Float),('y',Float),('z',Float),('has_visibility',Bool),
                ('visibility',Float),('has_presence',Bool),('presence',Float),('name',c.c_char_p)]

class Points(c.Structure):
    _fields_ = [('points',Ptr(Point)),('count',UInt)]

class FaceResult(c.Structure):
    _fields_ = [('sets',Ptr(Points)),('count',UInt),('shapes',Handle),('num_shapes',UInt),
                ('matrices',Handle),('num_matrices',UInt)]

class PoseResult(c.Structure):
    _fields_ = [('masks',Handle),('num_masks',UInt),('sets',Ptr(Points)),('count',UInt),
                ('world',Handle),('num_world',UInt)]

COMMON = [('base',Base),('mode',c.c_int),('limit',c.c_int),('detection',Float),
          ('presence',Float),('tracking',Float)]

class FaceOptions(c.Structure):
    _fields_ = COMMON+[('blendshapes',Bool),('matrices',Bool),('callback',Handle)]

class PoseOptions(c.Structure):
    _fields_ = COMMON+[('masks',Bool),('callback',Handle)]

def bind(lib, name, *types, status=True):
    fn = getattr(lib,name)
    if not status:
        fn.restype,fn.argtypes = None,types
        return fn
    fn.restype,fn.argtypes = c.c_int,(*types,Ptr(c.c_char_p))
    def checked(*args):
        error = c.c_char_p()
        if fn(*args,c.byref(error)):
            if error:
                lib.MpErrorFree(error)
            raise RuntimeError(name+' failed')
    return checked

@contextmanager
def detector(lib, name, options, result_type):
    prefix = 'Mp'+name+'Landmarker'
    create = bind(lib,prefix+'Create',Ptr(type(options)),Ptr(Handle))
    detect = bind(lib,prefix+'DetectImage',Handle,Handle,Handle,Ptr(result_type))
    free = bind(lib,prefix+'CloseResult',Ptr(result_type),status=False)
    close = bind(lib,prefix+'Close',Handle)
    handle = Handle()
    create(c.byref(options),c.byref(handle))
    @contextmanager
    def run(image):
        result = result_type()
        detect(handle,image,None,c.byref(result))
        try:
            yield result
        finally:
            free(c.byref(result))
    try:
        yield run
    finally:
        close(handle)

def ppm(stream):
    if stream.seekable():
        stream.seek(0)
    for _ in range(181):
        magic = stream.readline(8)
        if not magic:
            return
        if magic != b'P6\n':
            raise ValueError('unexpected frame type')
        w,h = map(int,stream.readline(32).split())
        if not (1 <= w <= 384 and 1 <= h <= 384) or stream.readline(8) != b'255\n':
            raise ValueError('bad frame dimensions')
        pixels = stream.read(w*h*3)
        if len(pixels) != w*h*3:
            raise ValueError('incomplete frame')
        yield w,h,pixels
    if stream.read(1):
        raise ValueError('frame limit')

def tilt(a,b,w,h):
    return round(math.degrees(math.atan2(abs(a.y-b.y)*h,abs(a.x-b.x)*w)),1)

def shoulder(point):
    return (point.has_visibility and point.visibility >= .75 and
            (not point.has_presence or point.presence >= .75) and
            .015 < point.x < .985 and .015 < point.y < .985)

def observe(image,face,pose,w,h):
    with face(image) as result:
        if result.count != 1:
            return 'multi' if result.count > 1 else 'missing'
        if result.sets[0].count < 455:
            return 'missing'
        p = result.sets[0].points
        x = (p[234].x+p[454].x)/2
        y1,y2 = p[10].y,p[152].y
        size = y2-y1
        if not (.0 < x < 1 and .0 < size < 2 and size*h >= 40 and
                abs(p[33].x-p[263].x)*w >= 16):
            return 'small'
        margin = min(y1,1-y2,p[234].x,1-p[454].x)
        roll = tilt(p[33],p[263],w,h)
        nose = p[1].x,p[1].y
    slope = None
    with pose(image) as result:
        if result.count == 1 and result.sets[0].count >= 13:
            p = result.sets[0].points
            a,b = p[11],p[12]
            # A pose belonging to another subject is not usable.
            same = abs(p[0].x-nose[0]) < .12 and abs(p[0].y-nose[1]) < .12
            if same and shoulder(a) and shoulder(b) and abs(a.x-b.x) >= .16:
                slope = tilt(a,b,w,h)
    return [round(x,3),round(size,3),round(margin,3),roll,slope]

def main():
    if hasattr(os,'sched_getaffinity'):
        os.sched_setaffinity(0,{min(os.sched_getaffinity(0))})
    root = Path(sys.argv[1]).resolve()
    lib = c.CDLL(str(root/('libmediapipe.dll' if sys.platform=='win32' else 'libmediapipe.so')))
    bind(lib,'MpErrorFree',c.c_char_p,status=False)
    create = bind(lib,'MpImageCreateFromUint8Data',c.c_int,c.c_int,c.c_int,
                  c.c_char_p,c.c_int,Ptr(Handle))
    free = bind(lib,'MpImageFree',Handle,status=False)
    def base(name):
        return Base(None,0,os.fsencode(root/name),0)
    with ExitStack() as stack:
        face = stack.enter_context(detector(lib,'Face',
            FaceOptions(base('face_landmarker.task'),1,2,.55,.55,.5,False,False,None),FaceResult))
        pose = stack.enter_context(detector(lib,'Pose',
            PoseOptions(base('pose_landmarker_lite.task'),1,1,.55,.55,.5,False,None),PoseResult))
        for w,h,pixels in ppm(sys.stdin.buffer):
            image = Handle()
            create(1,w,h,pixels,len(pixels),c.byref(image))
            try:
                print(json.dumps(observe(image,face,pose,w,h),allow_nan=False),flush=True)
            finally:
                free(image)

if __name__=='__main__':
    main()
