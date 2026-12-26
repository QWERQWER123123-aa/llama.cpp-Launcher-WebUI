"""Own exactly one llama-server child and its public API listener."""
import asyncio
from collections import deque
import contextlib
import ctypes
import os
from pathlib import Path
import socket
import subprocess
import time

import aiohttp

from configuration import check_files, command
from gateway import Gateway

HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def attach_job(pid):
    # Windows closes the last handle on console close or launcher termination.
    if os.name != "nt":
        return None
    from ctypes import wintypes as w

    class Limits(ctypes.Structure):
        _fields_ = [("perProcess", ctypes.c_int64), ("perJob", ctypes.c_int64),
                    ("flags", w.DWORD), ("minWS", ctypes.c_size_t), ("maxWS", ctypes.c_size_t),
                    ("activeLimit", w.DWORD), ("affinity", ctypes.c_size_t),
                    ("priority", w.DWORD), ("scheduling", w.DWORD)]

    class Extended(ctypes.Structure):
        _fields_ = [("basic", Limits), ("io", ctypes.c_uint64 * 6),
                    ("memory", ctypes.c_size_t * 4)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = kernel.OpenProcess.restype = w.HANDLE
    job = w.HANDLE(kernel.CreateJobObjectW(None, None))
    child = w.HANDLE(kernel.OpenProcess(0x0101, False, pid))
    info = Extended()
    info.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    try:
        if (job and child and kernel.SetInformationJobObject(job, 9, ctypes.byref(info),
                                                            ctypes.sizeof(info))
                and kernel.AssignProcessToJobObject(job, child)):
            return job
        if job:
            kernel.CloseHandle(job)
    finally:
        if child:
            kernel.CloseHandle(child)
    return None


class Engine:
    def __init__(self, history, client):
        self.history = history
        self.client = client
        self.lock = asyncio.Lock()
        self.logs = deque(maxlen=600)
        self.sequence = 0
        self.gateway = self.proc = self.job = self.watcher = None
        self.phase = "stopped"
        self.started = 0
        self.error = ""

    def log(self, message, kind="info"):
        self.sequence += 1
        self.logs.append(dict(id=self.sequence, time=time.strftime("%H:%M:%S"),
                              kind=kind, message=message[:4096]))

    def state(self, config):
        active = self.gateway.config if self.gateway else None
        return dict(phase=self.phase, error=self.error, pid=self.proc.pid if self.proc else None,
                    uptime=int(time.monotonic() - self.started) if self.proc else 0,
                    pending=bool(active and active != config),
                    inflight=self.gateway.inflight if self.gateway else 0,
                    active={k: active[k] for k in ("port", "model", "alias", "host", "mode")} |
                    {"secured": bool(active["key"])}
                    if active else None)

    async def start(self, c):
        check_files(c)
        async with self.lock:
            if self.proc:
                raise ValueError("服务已启动，请先停止或重启服务")
            self.phase, self.error = "loading", ""
            self.gateway = gw = Gateway(c, self.client, self.history)
            try:
                await gw.listen()
                with socket.socket() as sock:
                    sock.bind(("127.0.0.1", 0))
                    port = sock.getsockname()[1]
                gw.upstream = f"http://127.0.0.1:{port}"
                args = command(c, port)
                env = {k: v for k, v in os.environ.items() if not k.startswith("LLAMA_ARG_")}
                env["LLAMA_API_KEY"] = gw.secret
                self.log("加载模型  " + Path(c["model"]).name)
                self.proc = await asyncio.create_subprocess_exec(
                    *args, cwd=Path(c["binary"]).parent, env=env, creationflags=HIDDEN,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                    stdin=asyncio.subprocess.DEVNULL, limit=1024 * 1024)
            except Exception as exc:
                await gw.runner.cleanup()
                self.gateway = None
                self.phase = "error"
                self.error = f"无法启动，请检查端口 {c['port']} 和程序路径：{exc}"
                self.log(self.error, "error")
                raise ValueError(self.error) from exc
            self.job = attach_job(self.proc.pid)
            if os.name == "nt" and not self.job:
                self.log("未能关联 Windows 作业，请先停止服务再退出面板", "warn")
            self.started = time.monotonic()
            self.watcher = asyncio.create_task(self.watch(self.proc, gw))

    async def read_output(self, proc, secret):
        buf = b""
        while chunk := await proc.stdout.read(16384):
            parts = (buf + chunk).replace(b"\r", b"\n").split(b"\n")
            buf = parts.pop()[:16384]
            for part in parts:
                msg = part.decode("utf-8", "replace").strip().replace(secret, "***")
                if msg and "/health " not in msg:
                    level = ("error" if " E " in msg or "error" in msg.lower() or "failed" in msg.lower()
                             else "warn" if " W " in msg or "warn" in msg.lower() else "server")
                    self.log(msg, level)
        if buf:
            self.log(buf.decode("utf-8", "replace").replace(secret, "***"), "server")

    async def probe(self, gw):
        while self.phase == "loading":
            try:
                async with self.client.get(gw.upstream + "/health", timeout=2,
                                           headers={"Authorization": "Bearer " + gw.secret}) as resp:
                    if resp.status == 200 and self.phase == "loading":
                        self.phase, gw.ready = "running", True
                        self.log(f"模型已就绪，API 监听 {gw.config['host']}:{gw.config['port']}")
                        return
            except (aiohttp.ClientError, TimeoutError):
                pass
            await asyncio.sleep(.5)

    async def watch(self, proc, gw):
        reader = asyncio.create_task(self.read_output(proc, gw.secret))
        probe = asyncio.create_task(self.probe(gw))
        code = await proc.wait()
        probe.cancel()
        gw.ready = False
        await asyncio.gather(reader, probe, return_exceptions=True)
        await gw.runner.cleanup()
        if self.job:
            ctypes.windll.kernel32.CloseHandle(self.job)
        self.job = self.proc = self.gateway = None
        if self.phase == "stopping":
            self.phase = "stopped"
            self.log("服务已停止，已释放 API 端口")
        else:
            self.phase = "error"
            self.error = f"llama-server 意外退出（代码 {code}），请查看运行日志"
            self.log(self.error, "error")

    async def stop(self):
        async with self.lock:
            if not self.proc:
                self.phase, self.error = "stopped", ""
                return
            self.phase = "stopping"
            self.gateway.ready = False
            with contextlib.suppress(ProcessLookupError):
                self.proc.terminate()
            try:
                await asyncio.wait_for(asyncio.shield(self.watcher), 6)
            except TimeoutError:
                if self.proc:
                    with contextlib.suppress(ProcessLookupError):
                        self.proc.kill()
                await self.watcher
