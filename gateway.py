"""Local inference API, streaming response accounting, and request history."""
import asyncio
import contextlib
import json
import math
import secrets
import sqlite3
import time

import aiohttp
from aiohttp import web


class History:
    def __init__(self, file):
        self.db = sqlite3.connect(file, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=NORMAL;
            CREATE TABLE IF NOT EXISTS calls (
                id INTEGER PRIMARY KEY, ts INTEGER, path TEXT, model TEXT,
                status INTEGER, ms INTEGER, input INTEGER, output INTEGER, tps REAL
            );
            CREATE INDEX IF NOT EXISTS calls_ts ON calls(ts);
        """)
        if 'tps' not in {row['name'] for row in self.db.execute('PRAGMA table_info(calls)')}:
            self.db.execute('ALTER TABLE calls ADD COLUMN tps REAL')
        self.purge()

    def purge(self):
        self.db.execute("DELETE FROM calls WHERE ts < ?", (int(time.time()) - 30 * 86400,))
        self.next_purge = time.time() + 3600

    def record(self, path, model, status, elapsed, prompt, generated, tps=None):
        if time.time() > self.next_purge:
            self.purge()
        self.db.execute("""INSERT INTO calls(ts,path,model,status,ms,input,output,tps)
                        VALUES (?,?,?,?,?,?,?,?)""",
                        (int(time.time()), path, model, status, elapsed, prompt, generated, tps))

    def page(self, page, failed, limit=20):
        where = " WHERE status >= 400" if failed else ""
        total = self.db.execute("SELECT COUNT(*) FROM calls" + where).fetchone()[0]
        page = min(max(1, (total + limit - 1) // limit), max(1, page))
        rows = self.db.execute("SELECT * FROM calls" + where + " ORDER BY id DESC LIMIT ? OFFSET ?",
                               (limit, (page - 1) * limit))
        return dict(page=page, total=total, rows=[dict(row) for row in rows])

    def stats(self, span):
        step, length = {"1h": (120, 30), "24h": (3600, 24), "7d": (21600, 28)}[span]
        end = int(time.time()) + 1
        start = end - length * step
        rows = self.db.execute("""
            SELECT (ts-?)/? AS i, COUNT(*) AS n, SUM(ms) AS ms,
                   SUM(COALESCE(input,0) + COALESCE(output,0)) AS tokens,
                   SUM(status>=400) AS failed
            FROM calls WHERE ts>=? AND ts<? GROUP BY i""", (start, step, start, end))
        series = [[0, 0, None, None] for _ in range(length)]
        count = tokens = duration = failed = 0
        for row in rows:
            count += row["n"]
            tokens += row["tokens"]
            duration += row["ms"]
            failed += row["failed"]
            series[row["i"]] = [row["n"], row["tokens"], round(row["ms"] / row["n"]),
                                round(100 * (row["n"] - row["failed"]) / row["n"], 2)]
        return dict(start=start, step=step, values=series, count=count, tokens=tokens,
                    ms=round(duration / count) if count else None, failed=failed)


class Usage:
    """Only keep a partial SSE line or a bounded JSON response while forwarding."""
    def __init__(self, stream):
        self.stream = stream
        self.buf = bytearray()
        self.prompt = self.generated = self.tps = None
        self.skip = False

    def parse(self, data):
        try:
            obj = json.loads(data)
            if not isinstance(obj, dict):
                return
            if isinstance(obj.get("response"), dict):
                obj = obj["response"]
            usage = obj.get("usage") or {}
            timings = obj.get("timings") or {}
            p = usage.get("prompt_tokens", usage.get("input_tokens", obj.get("tokens_evaluated")))
            if p is None:
                # llama.cpp reports uncached prompt tokens in prompt_n. OpenAI usage
                # already includes cached input, so only add cache_n in this fallback.
                p, cached = timings.get("prompt_n"), timings.get("cache_n", 0)
                if type(p) is int and type(cached) is int and cached > 0:
                    p += cached
            g = usage.get("completion_tokens", usage.get("output_tokens",
                          obj.get("tokens_predicted", timings.get("predicted_n"))))
            if type(p) is int and 0 <= p < 2**40:
                self.prompt = p
            if type(g) is int and 0 <= g < 2**40:
                self.generated = g
            rate = timings.get("predicted_per_second")
            if type(rate) in (int, float) and 0 < rate < 1e12 and math.isfinite(rate):
                self.tps = round(rate, 2)
        except (ValueError, AttributeError, RecursionError):
            pass

    def feed(self, chunk):
        if not self.stream:
            if len(self.buf) + len(chunk) > 8 * 1024 * 1024:
                self.skip = True
                self.buf.clear()
            if not self.skip:
                self.buf.extend(chunk)
            return
        lines = chunk.split(b"\n")
        for i, part in enumerate(lines):
            if len(self.buf) + len(part) > 1024 * 1024:
                self.skip = True
            if not self.skip:
                self.buf.extend(part)
            if i < len(lines) - 1:
                if not self.skip and self.buf.startswith(b"data:"):
                    self.parse(self.buf[5:])
                self.buf.clear()
                self.skip = False

    def finish(self):
        if self.stream:
            self.feed(b"\n")
        elif self.buf:
            self.parse(self.buf)


def error(status, message):
    return web.json_response({"error": {"message": message, "code": status}}, status=status)


class Gateway:
    def __init__(self, config, session, history):
        self.config = config
        self.client = session
        self.history = history
        self.upstream = ""
        self.secret = secrets.token_urlsafe(32)
        self.ready = False
        self.inflight = 0
        app = web.Application(client_max_size=64 * 1024 * 1024)
        app.router.add_get("/health", self.health)
        app.router.add_get("/v1/models", self.request)
        for path in ("/v1/chat/completions", "/v1/completions", "/v1/embeddings",
                     "/v1/responses", "/v1/rerank", "/rerank", "/completion",
                     "/tokenize", "/detokenize", "/embeddings"):
            app.router.add_post(path, self.request)
        self.runner = web.AppRunner(app, access_log=None, shutdown_timeout=2)

    async def listen(self):
        await self.runner.setup()
        await web.TCPSite(self.runner, self.config["host"], self.config["port"]).start()

    async def health(self, request):
        return web.json_response({"status": "ok" if self.ready else "loading"},
                                 status=200 if self.ready else 503)

    async def request(self, request):
        t0 = time.perf_counter()
        key = self.config["key"]
        if not key:
            hosts = {f"{host}:{self.config['port']}" for host in ("127.0.0.1", "localhost")}
            if request.host not in hosts or request.headers.get("Origin") not in (
                    None, "http://" + request.host):
                return error(403, "Local clients only")
        elif not secrets.compare_digest(request.headers.get("Authorization", "").encode(),
                                        ("Bearer " + key).encode()):
            return error(401, "Invalid API key")
        if not self.ready:
            return error(503, "Model is loading")
        status = 502
        usage = Usage(False)
        out = None
        self.inflight += 1
        try:
            body = await request.read()
            headers = {"Authorization": "Bearer " + self.secret,
                       "Content-Type": request.headers.get("Content-Type", "application/json")}
            async with self.client.request(
                request.method, self.upstream + request.path, data=body, headers=headers,
                allow_redirects=False
            ) as response:
                status = response.status
                usage = Usage(response.content_type == "text/event-stream")
                out = web.StreamResponse(status=status, headers={
                    "Content-Type": response.headers.get("Content-Type", "application/json"),
                    "Cache-Control": "no-store",
                })
                await out.prepare(request)
                async for chunk in response.content.iter_any():
                    usage.feed(chunk)
                    await out.write(chunk)
                usage.finish()
                await out.write_eof()
                return out
        except web.HTTPException as exc:
            status = exc.status
            raise
        except (asyncio.CancelledError, ConnectionResetError):
            status = 499
            raise
        except (aiohttp.ClientError, OSError, TimeoutError):
            status = 502
            if out is not None and out.prepared:
                out.force_close()
                if request.transport:
                    request.transport.close()
                return out
            return error(status, "llama-server unavailable")
        finally:
            self.inflight -= 1
            with contextlib.suppress(sqlite3.Error):
                self.history.record(request.path, self.config["alias"], status,
                                    round((time.perf_counter() - t0) * 1000),
                                    usage.prompt, usage.generated, usage.tps)
