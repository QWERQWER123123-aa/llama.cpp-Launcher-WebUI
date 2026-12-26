"""LlamaDeck · local llama.cpp launcher."""
import argparse
import asyncio
import contextlib
import json
import subprocess
import sys
import webbrowser

import aiohttp
from aiohttp import web

import configuration as cfg
from engine import Engine, HIDDEN
from gateway import History
from monitoring import Monitor

WEB = cfg.ROOT / "web"


class Dashboard:
    def __init__(self, port):
        self.port = port
        self.config = cfg.load()
        self.monitor = Monitor()
        self.dialog = None
        self.actions = asyncio.Lock()

    async def lifespan(self, app):
        self.history = History(cfg.DATA / "calls.sqlite3")
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, sock_connect=4,
                                                                       sock_read=3600),
                                         cookie_jar=aiohttp.DummyCookieJar()) as client:
            self.client = client
            self.engine = Engine(self.history, client)
            self.engine.log("控制面板已就绪")
            if self.monitor.gpu:
                self.engine.log("GPU 监控已连接  ·  " + self.monitor.gpu)
            task = asyncio.create_task(self.monitor.run())
            try:
                yield
            finally:
                if self.dialog and self.dialog.returncode is None:
                    self.dialog.kill()
                await self.engine.stop()
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
                self.history.db.close()

    @web.middleware
    async def guard(self, request, handler):
        origin = request.headers.get("Origin")
        hosts = {f"127.0.0.1:{self.port}", f"localhost:{self.port}"}
        if request.host not in hosts or origin not in (None, "http://" + request.host):
            raise web.HTTPForbidden()
        if request.path.startswith("/control/") and (
                request.headers.get("X-LlamaDeck") != "1" or request.content_type != "application/json"):
            raise web.HTTPForbidden()
        try:
            result = await handler(request)
        except (ValueError, OSError, TypeError, KeyError) as exc:
            result = web.json_response({"error": str(exc)}, status=400)
        result.headers.update({"Cache-Control": "no-store",
                               "X-Content-Type-Options": "nosniff",
                               "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; "
                                                          "style-src 'self' 'unsafe-inline'; object-src 'none'; "
                                                          "base-uri 'none'; form-action 'none'"})
        return result

    async def control(self, request):
        name = request.match_info["action"]
        data = await request.json()
        if not isinstance(data, dict):
            raise ValueError("参数错误")
        if name == "init":
            # Check on each page load, even if the dashboard process was already running.
            async with self.actions:
                bundled = cfg.DEFAULTS["binary"]
                found = cfg.binary_available(bundled)
                if found and self.config["binary"] != bundled:
                    # Do not mutate the configuration owned by an active inference process.
                    self.config = dict(self.config, binary=bundled)
                available = found or cfg.binary_available(self.config["binary"])
                detection = (found, self.config["binary"], available)
                if detection != getattr(self, "last_detection", None):
                    self.last_detection = detection
                    if found:
                        self.engine.log("已自动识别 " + bundled)
                    else:
                        self.engine.log("项目目录中未找到 " + bundled + "，请手动选择程序", "warn")
                return web.json_response(dict(config=self.config, defaults=cfg.DEFAULTS, models=cfg.models(),
                                              choices=cfg.CHOICES, limits=cfg.LIMITS,
                                              bundledFound=found, binaryFound=available))
        if name == "state":
            value = dict(engine=self.engine.state(self.config), monitor=self.monitor.snapshot())
            if data.get("span"):
                value["stats"] = self.history.stats(data["span"])
            if data.get("history"):
                value["history"] = self.history.page(int(data.get("page", 1)), data.get("failed", False),
                                                     5 if data["history"] == "recent" else 20)
            if data.get("logs"):
                if data.get("lastLog") != self.engine.sequence:
                    value["logs"] = list(self.engine.logs)
            return web.json_response(value)
        if name == "models":
            return web.json_response(cfg.models())
        if name == "browse":
            return web.json_response(await self.browse(data.get("field")))
        if name == "test":
            return web.json_response(await self.test())
        if name == "preview":
            c = cfg.validate(data["config"])
            return web.json_response(subprocess.list2cmdline(cfg.command(c, "<自动端口>")))
        if name not in {"start", "save", "stop", "restart", "binary"}:
            raise web.HTTPNotFound()
        async with self.actions:
            if name != "stop":
                if name == "start" and self.engine.proc:
                    raise ValueError("服务已启动，请先停止或重启服务")
                if name == "binary":
                    config = cfg.validate(dict(self.config, binary=data["path"]))
                    cfg.check_binary(config)
                else:
                    config = cfg.validate(data["config"])
                    if config["port"] == self.port:
                        raise ValueError("本地 API 不能与控制面板共用端口")
                    if name != "save":
                        cfg.check_files(config)
                    elif data.get("checkBinary"):
                        cfg.check_binary(config)
                cfg.save(config)
                self.config = config
                if name == "binary":
                    self.engine.log("已手动选择 " + config["binary"])
            if name in {"stop", "restart"}:
                await self.engine.stop()
            if name in {"start", "restart"}:
                await self.engine.start(self.config)
        return web.json_response(dict(config=self.config, engine=self.engine.state(self.config),
                                      binaryFound=cfg.binary_available(self.config["binary"])))

    async def browse(self, field):
        if field not in ("model", "mmproj", "binary"):
            raise ValueError("请选择文件类型")
        if self.dialog and self.dialog.returncode is None:
            raise ValueError("请先完成已打开的文件选择")
        self.dialog = proc = await asyncio.create_subprocess_exec(
            sys.executable, str(cfg.ROOT / "configuration.py"), field,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, creationflags=HIDDEN)
        try:
            stdout, _ = await asyncio.wait_for(proc.communicate(), 300)
            if proc.returncode:
                raise ValueError("无法打开系统文件选择器，请手动输入路径")
            return json.loads(stdout)
        except TimeoutError as exc:
            raise ValueError("文件选择已超时，请重试") from exc
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()

    async def test(self):
        gw = self.engine.gateway
        if not gw or not gw.ready:
            raise ValueError("请先启动服务并等待模型加载完成")
        url = f"http://127.0.0.1:{gw.config['port']}/v1/models"
        headers = {"Authorization": "Bearer " + gw.config["key"]} if gw.config["key"] else {}
        try:
            async with self.client.get(url, headers=headers, timeout=10) as resp:
                data = await resp.json()
                if resp.status != 200 or "data" not in data:
                    raise ValueError(f"连接失败：HTTP {resp.status}")
                return {"model": data["data"][0]["id"] if data["data"] else gw.config["alias"]}
        except (aiohttp.ClientError, TimeoutError) as exc:
            raise ValueError("无法连接本地 API，请查看运行日志") from exc

    def app(self):
        app = web.Application(middlewares=[self.guard], client_max_size=128 * 1024)
        app.cleanup_ctx.append(self.lifespan)
        app.router.add_post("/control/{action}", self.control)
        for file in WEB.iterdir():
            if file.suffix in (".html", ".css", ".js", ".svg", ".woff2"):
                async def serve(request, path=file):
                    return web.FileResponse(path)
                app.router.add_get("/" if file.name == "index.html" else "/" + file.name, serve)
        return app


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    opts = parser.parse_args()
    if not 1024 <= opts.port <= 65535:
        parser.error("面板端口的范围为 1024 至 65535")
    cfg.DATA.mkdir(exist_ok=True)
    (cfg.ROOT / "models").mkdir(exist_ok=True)
    url = f"http://127.0.0.1:{opts.port}/"

    def announce(_):
        print(f"LlamaDeck   {url}   (Ctrl+C to stop)", flush=True)
        if not opts.no_browser:
            webbrowser.open(url)

    try:
        app = Dashboard(opts.port).app()
        web.run_app(app, host="127.0.0.1", port=opts.port, print=announce, access_log=None,
                    shutdown_timeout=2)
    except OSError as exc:
        if getattr(exc, "winerror", None) == 10048 or exc.errno in (10048, 98, 48):
            print("端口已占用，若面板已启动请访问", url)
            if not opts.no_browser:
                webbrowser.open(url)
            return
        raise


if __name__ == "__main__":
    main()
