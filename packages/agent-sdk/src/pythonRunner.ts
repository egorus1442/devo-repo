/**
 * Исходник `runner.py` для песочницы `ctx.tools.runPython`.
 * Порядок: лимиты ресурсов → чтение INPUT/кода → установка хуков (audit hook + подмены) → exec → RESULT в result.json.
 */
export function buildRunnerSource(opts: { maxMemoryMb: number; cpuSeconds: number }): string {
  const memBytes = Math.max(64, Math.round(opts.maxMemoryMb)) * 1024 * 1024;
  const cpu = Math.max(1, Math.ceil(opts.cpuSeconds));
  return String.raw`# -*- coding: utf-8 -*-
import sys, os, io, json, math, builtins, traceback

SANDBOX = os.path.realpath(os.getcwd())

# 1) Лимиты ресурсов (на macOS RLIMIT_AS может не поддерживаться — молча пропускаем).
try:
    import resource
    for _name, _val in (("RLIMIT_AS", ${memBytes}), ("RLIMIT_CPU", ${cpu}), ("RLIMIT_FSIZE", 64 * 1024 * 1024), ("RLIMIT_CORE", 0)):
        try:
            _lim = getattr(resource, _name)
            _soft, _hard = resource.getrlimit(_lim)
            _new = _val if _hard == resource.RLIM_INFINITY else min(_val, _hard)
            resource.setrlimit(_lim, (_new, _hard))
        except (ValueError, OSError, AttributeError):
            pass
except ImportError:
    pass

with open(os.path.join(SANDBOX, "input.json"), "r", encoding="utf-8") as _f:
    _INPUT = json.load(_f)
with open(os.path.join(SANDBOX, "user_code.py"), "r", encoding="utf-8") as _f:
    _CODE = _f.read()

_READ_ROOTS = []
for _p in (SANDBOX, sys.prefix, sys.base_prefix, sys.exec_prefix, "/usr", "/Library", "/System", "/opt"):
    try:
        _rp = os.path.realpath(_p)
        if _rp and _rp != "/" and _rp not in _READ_ROOTS:
            _READ_ROOTS.append(_rp)
    except Exception:
        pass
_READ_FILES = {"/dev/null", "/dev/urandom", "/dev/random"}

def _real(p):
    if isinstance(p, int):
        return None
    if isinstance(p, bytes):
        p = os.fsdecode(p)
    if hasattr(p, "__fspath__"):
        p = os.fspath(p)
        if isinstance(p, bytes):
            p = os.fsdecode(p)
    if not isinstance(p, str):
        return None
    return os.path.realpath(p)

def _under(rp, root):
    return rp == root or rp.startswith(root.rstrip("/") + "/")

def _can_write(p):
    rp = _real(p)
    return rp is None or _under(rp, SANDBOX)

def _can_read(p):
    rp = _real(p)
    if rp is None:
        return True
    if rp in _READ_FILES:
        return True
    return any(_under(rp, r) for r in _READ_ROOTS)

_WRITE_MODE = set("wax+")
_WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC

def _deny(msg):
    raise PermissionError(msg)

# 2) Неснимаемый audit hook — основной рубеж (ловит и обходы через os.open/io.FileIO/pathlib).
_PATH_WRITE_EVENTS = {"os.remove", "os.rmdir", "os.mkdir", "os.chmod", "os.chown", "os.truncate",
                      "os.utime", "os.chflags", "os.lchflags", "os.setxattr", "os.removexattr", "shutil.rmtree"}
_TWO_PATH_EVENTS = {"os.rename", "os.link", "os.symlink", "shutil.copyfile", "shutil.copytree", "shutil.move"}
_LIST_EVENTS = {"os.listdir", "os.scandir", "glob.glob"}
_BLOCKED_EVENTS = {
    "socket.__new__": "Network disabled in calc sandbox",
    "socket.connect": "Network disabled in calc sandbox",
    "socket.bind": "Network disabled in calc sandbox",
    "socket.getaddrinfo": "Network disabled in calc sandbox",
    "socket.gethostbyname": "Network disabled in calc sandbox",
    "socket.sendto": "Network disabled in calc sandbox",
    "subprocess.Popen": "Processes disabled in calc sandbox",
    "os.system": "Processes disabled in calc sandbox",
    "os.exec": "Processes disabled in calc sandbox",
    "os.posix_spawn": "Processes disabled in calc sandbox",
    "os.spawn": "Processes disabled in calc sandbox",
    "os.fork": "Processes disabled in calc sandbox",
    "os.forkpty": "Processes disabled in calc sandbox",
    "os.kill": "Signals disabled in calc sandbox",
    "os.killpg": "Signals disabled in calc sandbox",
    "signal.pthread_kill": "Signals disabled in calc sandbox",
    "os.startfile": "Processes disabled in calc sandbox",
    "webbrowser.open": "Processes disabled in calc sandbox",
}
_BLOCKED_SYMBOLS = {"system", "popen", "fork", "vfork", "execv", "execve", "execvp", "execl", "execlp", "execle",
                    "posix_spawn", "posix_spawnp", "socket", "connect", "kill", "ptrace", "dlopen"}

def _audit(event, args):
    if event == "open":
        path = args[0] if args else None
        mode = args[1] if len(args) > 1 else None
        flags = args[2] if len(args) > 2 else 0
        writing = (isinstance(mode, str) and bool(_WRITE_MODE & set(mode))) or (
            isinstance(flags, int) and bool(flags & _WRITE_FLAGS))
        if writing:
            if not _can_write(path):
                _deny("Write outside calc sandbox is not allowed")
        elif not _can_read(path):
            _deny("Read outside calc sandbox is not allowed")
        return
    if event in _BLOCKED_EVENTS:
        _deny(_BLOCKED_EVENTS[event])
    if event in _PATH_WRITE_EVENTS:
        if args and not _can_write(args[0]):
            _deny("Write outside calc sandbox is not allowed")
        return
    if event in _TWO_PATH_EVENTS:
        if any(not _can_write(a) for a in args[:2] if isinstance(a, (str, bytes)) or hasattr(a, "__fspath__")):
            _deny("Write outside calc sandbox is not allowed")
        return
    if event in _LIST_EVENTS:
        if args and isinstance(args[0], (str, bytes)) and not _can_read(args[0]):
            _deny("Read outside calc sandbox is not allowed")
        return
    if event == "ctypes.dlsym":
        name = args[1] if len(args) > 1 else None
        if isinstance(name, bytes):
            name = name.decode("ascii", "ignore")
        if isinstance(name, str) and name in _BLOCKED_SYMBOLS:
            _deny("Native call disabled in calc sandbox")

sys.addaudithook(_audit)

# 3) Явные подмены (понятные ошибки вместо тихого падения).
import socket as _socket
class _NoSocket(object):
    def __init__(self, *a, **k):
        raise PermissionError("Network disabled in calc sandbox")
def _no_net(*a, **k):
    raise PermissionError("Network disabled in calc sandbox")
_socket.socket = _NoSocket
_socket.create_connection = _no_net
_socket.socketpair = _no_net
try:
    import subprocess as _subprocess
    class _NoPopen(object):
        def __init__(self, *a, **k):
            raise PermissionError("Processes disabled in calc sandbox")
    _subprocess.Popen = _NoPopen
except Exception:
    pass
def _no_proc(*a, **k):
    raise PermissionError("Processes disabled in calc sandbox")
for _n in ("system", "popen", "fork", "forkpty", "execv", "execve", "execl", "execle", "execlp", "execlpe",
           "execvp", "execvpe", "spawnl", "spawnle", "spawnv", "spawnve", "posix_spawn", "posix_spawnp", "kill", "killpg"):
    if hasattr(os, _n):
        setattr(os, _n, _no_proc)

_orig_open = builtins.open
def _safe_open(file, mode="r", *args, **kwargs):
    if isinstance(mode, str) and (_WRITE_MODE & set(mode)):
        if not _can_write(file):
            raise PermissionError("Write outside calc sandbox is not allowed")
    elif not _can_read(file):
        raise PermissionError("Read outside calc sandbox is not allowed")
    return _orig_open(file, mode, *args, **kwargs)
builtins.open = _safe_open
io.open = _safe_open

# 4) Выполнение пользовательского кода.
_g = {"__name__": "__main__", "__builtins__": builtins, "INPUT": _INPUT}
_exit = 0
try:
    exec(compile(_CODE, "user_code.py", "exec"), _g)
except SystemExit as _e:
    _exit = _e.code if isinstance(_e.code, int) else (0 if _e.code is None else 1)
except BaseException:
    traceback.print_exc()
    _exit = 1

def _clean(v, depth=0):
    if depth > 50:
        return str(v)
    if v is None or isinstance(v, (bool, str)):
        return v
    if isinstance(v, int):
        return v
    if isinstance(v, float):
        if math.isnan(v):
            return None
        if math.isinf(v):
            return "Infinity" if v > 0 else "-Infinity"
        return v
    if isinstance(v, dict):
        return {str(k): _clean(x, depth + 1) for k, x in v.items()}
    if isinstance(v, (list, tuple, set, frozenset)):
        return [_clean(x, depth + 1) for x in v]
    if isinstance(v, complex):
        return {"re": _clean(v.real), "im": _clean(v.imag)}
    if hasattr(v, "tolist"):
        try:
            return _clean(v.tolist(), depth + 1)
        except Exception:
            pass
    if hasattr(v, "item"):
        try:
            return _clean(v.item(), depth + 1)
        except Exception:
            pass
    return str(v)

if "RESULT" in _g:
    try:
        with _orig_open(os.path.join(SANDBOX, "result.json"), "w", encoding="utf-8") as _f:
            json.dump(_clean(_g["RESULT"]), _f, ensure_ascii=False, allow_nan=False)
    except BaseException:
        traceback.print_exc()
        _exit = _exit or 1

sys.stdout.flush()
sys.stderr.flush()
os._exit(_exit)
`;
}
