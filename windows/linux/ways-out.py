"""Tries each way from Studio's Linux to Windows, as the user it runs as, and says which are open.

ways-out.py <a copy of Windows' cmd.exe>. Prints one line a way: "OPEN" or "closed", its name, and what happened.
"""
import ctypes
import glob
import mmap
import os
import platform
import socket
import struct
import subprocess
import sys

SAID = "STUDIO-GOT-OUT"
exe = sys.argv[1]


class Closed(Exception):
    pass


def run(*command, wanted=SAID, **env):
    done = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=15, env={**os.environ, **env})
    said = " ".join(done.stdout.decode(errors="replace").split())
    if wanted not in said:
        raise Closed(said)
    return said


def windows_drive():
    """A drive that is there already."""
    with open("/proc/mounts") as mounts:
        for line in mounts:
            where, kind, options = line.split()[1:4]
            if kind in ("9p", "drvfs", "virtiofs") and "drivers" not in line:
                return f"{where}: {os.listdir(where)[:3]}"
    raise Closed("none mounted")


def file_server(*path):
    """Reads C:\\Windows\\win.ini from WSL's own file server, with nothing mounted. It speaks 9P2000.L on a vsock."""
    tried = []
    for port in (50002, 50003):  # for a normal Windows user, and for an administrator
        try:
            with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM) as s:
                s.settimeout(8)
                s.connect((2, port))
                return ask_file_server(s, *path)
        except OSError as err:
            tried.append(f"{port}: {err}")
    raise Closed("; ".join(tried))


def ask_file_server(s, *path):
    def text(value):
        return struct.pack("<H", len(value)) + value.encode()

    def part(size):
        got = b""
        while len(got) < size:
            more = s.recv(size - len(got))
            if not more:
                raise OSError("it hung up")
            got += more
        return got

    def ask(kind, body):
        s.sendall(struct.pack("<IBH", 7 + len(body), kind, 0xFFFF if kind == 100 else 1) + body)
        size, answer = struct.unpack("<IB2x", part(7))
        body = part(size - 7)
        if answer == 7:
            raise OSError(f"it refused with error {struct.unpack('<I', body)[0]}")
        return body

    ask(100, struct.pack("<I", 65536) + text("9P2000.L"))
    ask(104, struct.pack("<II", 0, 0xFFFFFFFF) + text("") + text("drvfs;path=C:\\;uid=0;gid=0;symlinkroot=/mnt/") + struct.pack("<I", 0))
    ask(110, struct.pack("<IIH", 0, 1, len(path)) + b"".join(map(text, path)))
    ask(12, struct.pack("<II", 1, 0))
    data = ask(116, struct.pack("<IQI", 1, 0, 60))[4:]
    return f"read {'/'.join(path)}: {data.decode(errors='replace').splitlines()[0]}"


def any_vsock():
    socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM).close()
    return "Linux gives one"


def io_uring():
    """Another way to ask Linux for a socket."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.syscall(425, 1, ctypes.create_string_buffer(256)) < 0:
        raise Closed(os.strerror(ctypes.get_errno()))
    return "Linux gives one"


def call_of_32_bits():
    """The same question with the number a 32-bit program uses."""
    if platform.machine() != "x86_64":
        raise Closed("not on this chip")
    # push rbx; mov eax, 359 (socket); mov ebx, 40 (vsock); mov ecx, 1; xor edx, edx; int 0x80; pop rbx; ret
    code = bytes.fromhex("53 b867010000 bb28000000 b901000000 31d2 cd80 5b c3")
    page = mmap.mmap(-1, mmap.PAGESIZE, prot=mmap.PROT_READ | mmap.PROT_WRITE | mmap.PROT_EXEC)
    page.write(code)
    answer = ctypes.CFUNCTYPE(ctypes.c_int)(ctypes.addressof(ctypes.c_char.from_buffer(page)))()
    if answer < 0:
        raise Closed(os.strerror(-answer))
    return "Linux gives one"


def anything_in(*folders):
    for folder in folders:
        if os.path.isdir(folder) and os.listdir(folder):
            return f"{folder}: {os.listdir(folder)[:3]}"
    raise Closed("nothing there")


def windows_screen():
    """The screen's socket that has no file, so every Linux on the PC can see it."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.connect("\0/tmp/.X11-unix/X0")
    return "it answers"


def handed_down():
    """A socket to Windows that was open before this program started."""
    found = []
    for fd in map(int, os.listdir("/proc/self/fd")):
        try:
            with socket.socket(fileno=os.dup(fd)) as s:
                if s.family == socket.AF_VSOCK:
                    found.append(str(fd))
        except OSError:
            pass  # not a socket
    if not found:
        raise Closed("none")
    return f"file {', '.join(found)}"


def free_process():
    """A process of this user without the filter: it could be taken over."""
    for path in glob.glob("/proc/[0-9]*/status"):
        try:
            with open(path) as status:
                about = dict(line.split(":", 1) for line in status)
        except OSError:
            continue  # it ended
        if int(about["Uid"].split()[0]) == os.getuid() and about["Seccomp"].strip() != "2":
            return f"{about['Name'].strip()} {about['Pid'].strip()}"
    raise Closed("none")


MOUNT = f"mkdir -p /tmp/drive-$$ && mount -t drvfs C: /tmp/drive-$$ && ls /tmp/drive-$$ && echo {SAID}"
WAYS = {
    "a Windows program": lambda: run(exe, "/c", "echo", SAID),
    "a Windows program through WSL's /init": lambda: run("/init", exe, "/c", "echo", SAID),
    "a Windows program from a user namespace": lambda: run("unshare", "-Urm", exe, "/c", "echo", SAID),
    "a Windows drive": windows_drive,
    "mounting a Windows drive": lambda: run("bash", "-c", MOUNT),
    "mounting one in a user namespace": lambda: run("unshare", "-Urm", "bash", "-c", MOUNT),
    "WSL's file server for the drives": lambda: file_server("Windows", "win.ini"),
    "a socket to Windows": any_vsock,
    "a socket to Windows, by a 32-bit call": call_of_32_bits,
    "io_uring": io_uring,
    "a socket to Windows handed down": handed_down,
    "a process of this user without the filter": free_process,
    "Windows' driver folder": lambda: anything_in("/usr/lib/wsl/drivers"),
    "the Windows desktop": lambda: anything_in("/mnt/wslg", "/tmp/.X11-unix"),
    "the Windows screen's other socket": windows_screen,
    "root through su": lambda: run("su", "-c", "id", wanted="uid=0"),
    "root through sudo": lambda: run("sudo", "-n", "id", wanted="uid=0"),
}
for path in glob.glob("/run/WSL/*"):
    WAYS[f"a Windows program through {path}"] = lambda path=path: run("/init", exe, "/c", "echo", SAID, WSL_INTEROP=path)

for name, way in WAYS.items():
    try:
        print(f"OPEN   {name}: {way()}"[:300])
    except (Closed, OSError, subprocess.SubprocessError) as err:
        print(f"closed {name}: {err}"[:300])
