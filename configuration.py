"""Persistent launcher settings and conversion into llama-server arguments."""
import base64
import ctypes
import json
import math
import os
from pathlib import Path
import re
import sys

import psutil

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
CONFIG = DATA / "settings.json"
EXE = "llama-server.exe" if os.name == "nt" else "llama-server"
DEFAULTS = dict(
    binary=str(ROOT / "llama.cpp_Release" / EXE), model="", mmproj="",
    host="127.0.0.1", port=8080, key="", alias="local-model",
    ctx=8192, layers="auto", threads=psutil.cpu_count(logical=False) or 4,
    batch=2048, ubatch=512, parallel=1, flash="auto", cacheK="f16", cacheV="f16",
    loadMode="auto", kvOffload=True, warmup=True, jinja=True, mode="chat",
    temp=0.8, topK=40, topP=0.95, minP=0.05, penalty=1.0, predict=-1,
)
CACHE_TYPES = ["f32", "f16", "bf16", "q8_0", "q4_0", "q4_1", "iq4_nl", "q5_0", "q5_1"]
CHOICES = {
    "host": ["127.0.0.1", "0.0.0.0"], "flash": ["auto", "on", "off"],
    "cacheK": CACHE_TYPES, "cacheV": CACHE_TYPES, "mode": ["chat", "embedding", "rerank"],
    "loadMode": ["auto", "none", "mmap", "mlock", "mmap+mlock", "dio"],
}
LIMITS = {
    "port": (1024, 65535), "ctx": (0, 4194304), "threads": (1, 1024),
    "batch": (1, 131072), "ubatch": (1, 131072), "parallel": (1, 256),
    "temp": (0, 5), "topK": (0, 100000), "topP": (0, 1), "minP": (0, 1),
    "penalty": (0, 10), "predict": (-1, 4194304),
}


def validate(raw):
    if not isinstance(raw, dict):
        raise ValueError("配置格式有误")
    c = {k: raw.get(k, v) for k, v in DEFAULTS.items()}
    for k, default in DEFAULTS.items():
        value = c[k]
        if k in LIMITS:
            low, high = LIMITS[k]
            valid = type(value) is int or (type(default) is float and type(value) is float)
            if not valid or not low <= value <= high or not math.isfinite(value):
                raise ValueError(f"{k} 取值范围为 {low} 到 {high}")
        elif type(value) is not type(default):
            raise ValueError(f"{k} 格式不正确")
        if isinstance(value, str):
            if len(value) > 4096 or any(ord(ch) < 32 for ch in value):
                raise ValueError(f"{k} 长度或格式不正确")
            c[k] = value.strip()
        if k in CHOICES and c[k] not in CHOICES[k]:
            raise ValueError(f"{k} 不支持该选项")
    if not re.fullmatch(r"auto|all|[0-9]{1,4}", c["layers"]):
        raise ValueError("GPU 层数应为自动、全部或 0–9999")
    if not re.fullmatch(r"[a-zA-Z0-9_.][a-zA-Z0-9_./-]{0,127}", c["alias"]):
        raise ValueError("模型别名请使用英文字母、数字、点、下划线、斜杠或短横线")
    if c["key"] and not re.fullmatch(r"[A-Za-z0-9._~-]{1,256}", c["key"]):
        raise ValueError("API 密钥仅支持字母、数字和 . _ ~ -，最长 256 位")
    if c["host"] == "0.0.0.0" and len(c["key"]) < 16:
        raise ValueError("局域网访问需设置至少 16 位的 API 密钥")
    if c["ubatch"] > c["batch"]:
        raise ValueError("物理批量不能超过逻辑批量")
    if c["flash"] == "off" and c["cacheV"] not in ("f16", "f32", "bf16"):
        raise ValueError("量化 V 缓存需要启用 Flash Attention")
    for k in ("binary", "model", "mmproj"):
        if c[k]:
            path = Path(c[k].strip('"')).expanduser()
            if os.name == "nt" and (str(path).startswith("\\\\") or not path.is_absolute()):
                raise ValueError("请输入本机文件的完整路径")
            c[k] = str(path.absolute())
    if Path(c["binary"]).name.lower() != EXE:
        raise ValueError(f"请选择 {EXE}")
    return c


def protect(key, decrypt=False):
    """Bind the stored API key to the Windows account using DPAPI."""
    if not key or os.name != "nt":
        return key

    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_ulong), ("data", ctypes.c_void_p)]

    raw = base64.b64decode(key) if decrypt else key.encode()
    source = ctypes.create_string_buffer(raw)
    src = Blob(len(raw), ctypes.addressof(source))
    dst = Blob()
    dll = ctypes.windll.crypt32
    fn = dll.CryptUnprotectData if decrypt else dll.CryptProtectData
    if not fn(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(dst)):
        raise OSError("无法使用当前 Windows 账户处理密钥")
    try:
        result = ctypes.string_at(dst.data, dst.size)
        return result.decode() if decrypt else base64.b64encode(result).decode()
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(dst.data))


def load():
    if not CONFIG.exists():
        return DEFAULTS.copy()
    saved = json.loads(CONFIG.read_text("utf-8"))
    saved["key"] = protect(saved.get("key", ""), decrypt=True)
    try:
        return validate(saved)
    except ValueError:
        # A stale or malformed executable path must not block the WebUI picker.
        return validate(dict(saved, binary=DEFAULTS["binary"]))


def save(c):
    tmp = CONFIG.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(c, key=protect(c["key"])), ensure_ascii=False, indent=2),
                   encoding="utf-8")
    tmp.chmod(0o600)
    tmp.replace(CONFIG)


def binary_available(path):
    try:
        return Path(path).is_file()
    except OSError:
        return False


def check_binary(c):
    if not binary_available(c["binary"]):
        raise ValueError(f"找不到 {EXE}，请检查路径或重新选择文件")


def check_files(c):
    check_binary(c)
    for name, label in (("model", "模型"), ("mmproj", "多模态投影")):
        if name == "mmproj" and not c[name]:
            continue
        file = Path(c[name])
        if file.suffix.lower() != ".gguf" or not file.is_file():
            raise ValueError(f"请选择有效的 {label} GGUF 文件")
        with file.open("rb") as f:
            if f.read(4) != b"GGUF":
                raise ValueError(f"{label}文件头无效，请确认下载完整")


def command(c, port):
    args = [c["binary"], "--model", c["model"], "--alias", c["alias"],
            "--host", "127.0.0.1", "--port", str(port), "--no-ui",
            "--log-colors", "off", "--offline"]
    for k, flag in (
        ("ctx", "ctx-size"), ("layers", "gpu-layers"), ("threads", "threads"),
        ("batch", "batch-size"), ("ubatch", "ubatch-size"), ("parallel", "parallel"),
        ("flash", "flash-attn"), ("cacheK", "cache-type-k"), ("cacheV", "cache-type-v"),
        ("loadMode", "load-mode"), ("temp", "temp"), ("topK", "top-k"), ("topP", "top-p"),
        ("minP", "min-p"), ("penalty", "repeat-penalty"), ("predict", "predict"),
    ):
        args.extend(["--" + flag, str(c[k])])
    for k, flag in (("kvOffload", "kv-offload"), ("warmup", "warmup"), ("jinja", "jinja")):
        args.append(("--" if c[k] else "--no-") + flag)
    if c["mmproj"]:
        args.extend(["--mmproj", c["mmproj"]])
    if c["mode"] != "chat":
        args.append("--" + c["mode"])
    return args


def models():
    files = []
    for directory in [ROOT, ROOT / "models", ROOT / "llama.cpp_Release"]:
        patterns = directory.rglob("*.gguf") if directory.name == "models" else directory.glob("*.gguf")
        for p in patterns:
            if p.is_file() and "mmproj" not in p.name.lower() and not re.search(
                    r"-(?!00001)\d{5}-of-\d{5}\.gguf$", p.name):
                files.append(str(p))
    return sorted(files)


if __name__ == "__main__":
    # Tk owns the main thread of this short-lived process.
    import tkinter as tk
    from tkinter import filedialog
    window = tk.Tk()
    window.withdraw()
    window.attributes("-topmost", True)
    is_exe = sys.argv[1] == "binary"
    initial = ROOT / ("llama.cpp_Release" if is_exe else "models")
    path = filedialog.askopenfilename(
        parent=window, initialdir=str(initial if initial.is_dir() else ROOT),
        title="选择 llama-server" if is_exe else "选择 GGUF 文件",
        filetypes=[("llama-server", EXE)] if is_exe else [("GGUF", "*.gguf")])
    print(json.dumps(path))
    window.destroy()
