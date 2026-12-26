"""Run with `python -m unittest -v`. No external model or network is required."""
import asyncio
import json
from pathlib import Path
import random
import socket
import struct
import tempfile
import unittest
from unittest.mock import patch

import aiohttp
from aiohttp.test_utils import TestClient, TestServer

import configuration as cfg
from engine import Engine
from gateway import History, Usage
from launcher import Dashboard


def make_tiny_model(path):
    """Build a one-layer, randomly initialized GGUF for process and API tests only."""
    def string(s):
        data = s.encode()
        return struct.pack("<Q", len(data)) + data

    tokens = ["<unk>", "<s>", "</s>"] + [f"<0x{i:02X}>" for i in range(256)] + ["▁", "a"]
    vocab = len(tokens)
    metadata = {
        "general.architecture": "llama", "general.name": "test",
        "llama.context_length": 512, "llama.embedding_length": 64,
        "llama.block_count": 1, "llama.feed_forward_length": 128,
        "llama.attention.head_count": 2, "llama.attention.layer_norm_rms_epsilon": 1e-5,
        "tokenizer.ggml.model": "llama",
        "tokenizer.ggml.tokens": (8, b"".join(map(string, tokens))),
        "tokenizer.ggml.scores": (6, bytes(4 * vocab)),
        "tokenizer.ggml.token_type": (5, struct.pack(f"<{vocab}i", 2, 3, 3, *([6]*256), 1, 1)),
    }
    shapes = {
        "token_embd": (64, vocab), "output_norm": (64,), "output": (64, vocab),
        "blk.0.attn_norm": (64,), "blk.0.attn_q": (64, 64), "blk.0.attn_k": (64, 64),
        "blk.0.attn_v": (64, 64), "blk.0.attn_output": (64, 64),
        "blk.0.ffn_norm": (64,), "blk.0.ffn_gate": (64, 128), "blk.0.ffn_down": (128, 64),
        "blk.0.ffn_up": (64, 128),
    }
    rng = random.Random(42)
    with path.open("wb") as f:
        f.write(struct.pack("<4sIQQ", b"GGUF", 3, len(shapes), len(metadata)))
        for key, value in metadata.items():
            f.write(string(key))
            if isinstance(value, tuple):
                f.write(struct.pack("<IIQ", 9, value[0], vocab) + value[1])
            elif isinstance(value, str):
                f.write(struct.pack("<I", 8) + string(value))
            elif isinstance(value, int):
                f.write(struct.pack("<II", 4, value))
            else:
                f.write(struct.pack("<If", 6, value))
        data = bytearray()
        for name, dims in shapes.items():
            f.write(string(name + ".weight"))
            f.write(struct.pack(f"<I{len(dims)}QIQ", len(dims), *dims, 0, len(data)))
            n = dims[0] * (dims[1] if len(dims) == 2 else 1)
            weights = [rng.uniform(-.05, .05) for _ in range(n)] if len(dims) == 2 else [1.] * n
            data.extend(struct.pack(f"<{n}f", *weights))
        f.write(bytes(-f.tell() % 32))
        f.write(data)


class Tests(unittest.TestCase):
    def test_config(self):
        self.assertEqual(cfg.validate(cfg.DEFAULTS), cfg.DEFAULTS)
        for wrong in ({"host": "0.0.0.0"}, {"port": -1}, {"port": True}, {"layers": "bad"},
                      {"ubatch": 4096}, {"temp": float("nan")}, {"binary": "file.bat"}):
            with self.assertRaises(ValueError):
                cfg.validate(dict(cfg.DEFAULTS, **wrong))
        self.assertEqual(cfg.protect(cfg.protect("test-123"), True), "test-123")

    def test_usage(self):
        u = Usage(True)
        for b in b'data: {"usage":{"prompt_tokens":42,"completion_tokens":5}}\r\n\ndata: [DONE]':
            u.feed(bytes([b]))
        u.finish()
        self.assertEqual((u.prompt, u.generated), (42, 5))

    def test_cached_tokens(self):
        timings = dict(prompt_n=2, cache_n=20, predicted_n=4, predicted_per_second=62.154)
        for usage in (None, dict(prompt_tokens=22, completion_tokens=4)):
            u = Usage(False)
            u.feed(json.dumps(dict(usage=usage, timings=timings)).encode())
            u.finish()
            self.assertEqual((u.prompt, u.generated, u.tps), (22, 4, 62.15))

    def test_history(self):
        h = History(':memory:')
        self.addCleanup(h.db.close)
        h.record('/v1/chat/completions', 'test', 200, 50, 7, 4, 90)
        h.record('/v1/models', 'test', 500, 2, None, None)
        for span in ('1h', '24h', '7d'):
            stats = h.stats(span)
            self.assertEqual(stats['values'][-1], [2, 11, 26, 50.0])
            self.assertEqual(stats['failed'], 1)
        self.assertEqual(h.page(1, True)['total'], 1)
        self.assertEqual(h.page(2, False, 1)['rows'][0]['tps'], 90)


class PanelTest(unittest.IsolatedAsyncioTestCase):
    async def test_binary_detection_and_manual_selection(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(cfg, 'DATA', Path(folder)), \
                patch.object(cfg, 'CONFIG', Path(folder) / 'settings.json'), patch.dict(cfg.DEFAULTS):
            bundled = Path(folder) / 'llama.cpp_Release' / cfg.EXE
            manual = Path(folder) / 'manual server' / cfg.EXE
            cfg.DEFAULTS['binary'] = str(bundled)
            cfg.save(dict(cfg.DEFAULTS, binary='invalid', alias='my-model', ctx=4096))
            panel = Dashboard(0)
            async with TestClient(TestServer(panel.app())) as client:
                panel.port = client.server.port
                headers = {'X-LlamaDeck': '1'}

                async def init():
                    resp = await client.post('/control/init', json={}, headers=headers)
                    self.assertEqual(resp.status, 200)
                    return await resp.json()

                state = await init()
                self.assertFalse(state['bundledFound'])
                self.assertFalse(state['binaryFound'])
                for path in (str(manual), str(cfg.CONFIG), ''):
                    resp = await client.post('/control/binary', json={'path': path}, headers=headers)
                    self.assertEqual(resp.status, 400)
                manual.parent.mkdir()
                manual.touch()
                resp = await client.post('/control/binary', json={'path': str(manual)}, headers=headers)
                self.assertEqual(resp.status, 200)
                self.assertEqual(cfg.load(), dict(cfg.DEFAULTS, binary=str(manual), alias='my-model', ctx=4096))
                state = await init()
                self.assertFalse(state['bundledFound'])
                self.assertTrue(state['binaryFound'])
                self.assertEqual(state['config']['binary'], str(manual))

                # Simulate installing the bundled program with the panel still open.
                bundled.parent.mkdir()
                bundled.touch()
                state = await init()
                self.assertTrue(state['bundledFound'])
                self.assertEqual(state['config']['binary'], str(bundled))
                self.assertEqual(state['config']['alias'], 'my-model')
                self.assertIsNone(panel.engine.proc)

    async def test_controls(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(cfg, 'DATA', Path(folder)), \
                patch.object(cfg, 'CONFIG', Path(folder) / 'settings.json'):
            panel = Dashboard(0)
            async with TestClient(TestServer(panel.app())) as client:
                panel.port = client.server.port
                self.assertEqual((await client.get('/')).status, 200)
                self.assertEqual((await client.post('/control/init', json={})).status, 403)
                headers = {'X-LlamaDeck': '1'}
                bad_origin = dict(headers, Origin='https://example.org')
                self.assertEqual((await client.post('/control/init', json={}, headers=bad_origin)).status, 403)
                config = dict(cfg.DEFAULTS, port=panel.port)
                conflict = await client.post('/control/save', json={'config': config}, headers=headers)
                self.assertEqual(conflict.status, 400)
                config.update(port=8080 if panel.port != 8080 else 8081, alias='test-local', key='test-key')
                saved = await client.post('/control/save', json={'config': config}, headers=headers)
                self.assertEqual(saved.status, 200)
                self.assertEqual(cfg.load(), config)
                preview = await client.post('/control/preview', json={'config': config}, headers=headers)
                command = await preview.json()
                self.assertIn('--alias test-local', command)
                self.assertNotIn(config['key'], command)
                missing = await client.post('/control/start', json={'config': config}, headers=headers)
                self.assertEqual(missing.status, 400)
                state = await client.post('/control/state', json={'span': '24h', 'logs': True}, headers=headers)
                result = await state.json()
                self.assertEqual(result['engine']['phase'], 'stopped')
                self.assertEqual(result['stats']['count'], 0)
                self.assertTrue(result['logs'])


@unittest.skipUnless(Path(cfg.DEFAULTS["binary"]).is_file(), "llama-server not installed")
class EngineTest(unittest.IsolatedAsyncioTestCase):
    async def test_inference(self):
        with tempfile.TemporaryDirectory() as temp:
            model = Path(temp) / "测试 model.gguf"
            make_tiny_model(model)
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            config = cfg.validate(dict(cfg.DEFAULTS, key="test-only", port=port,
                                       model=str(model), ctx=512, layers="auto"))
            history = History(":memory:")
            url = f"http://127.0.0.1:{port}"
            headers = {"Authorization": "Bearer test-only"}
            async with aiohttp.ClientSession() as client:
                engine = Engine(history, client)
                try:
                    await engine.start(config)
                    async with asyncio.timeout(50):
                        while engine.phase == "loading":
                            await asyncio.sleep(.15)
                    self.assertEqual(engine.phase, "running")
                    async with client.get(url + "/v1/models") as r:
                        self.assertEqual(r.status, 401)
                    async with client.get(url + "/v1/models", headers=headers) as r:
                        self.assertEqual(r.status, 200, await r.text())
                    for stream in [False, True]:
                        # Keep random weights from sampling arbitrary, invalid UTF-8 bytes.
                        req = dict(prompt="a", max_tokens=4, stream=stream, model=config["alias"],
                                   logit_bias={"260": 100}, temperature=0)
                        async with client.post(url + "/v1/completions", json=req, headers=headers) as r:
                            body = await r.text()
                            self.assertEqual(r.status, 200, body)
                            if stream:
                                self.assertIn("data: [DONE]", body)
                            else:
                                self.assertGreater(json.loads(body)["usage"]["total_tokens"], 0)
                            row = history.page(1, False)["rows"][0]
                            self.assertTrue(row["output"], body)
                            if not stream:
                                prompt = json.loads(body)["usage"]["prompt_tokens"]
                            self.assertEqual(row['input'], prompt)
                    self.assertEqual(history.stats("1h")["count"], 3)
                except BaseException:
                    print("\n".join(item["message"] for item in engine.logs)[-2500:])
                    raise
                finally:
                    await engine.stop()
                    history.db.close()
                self.assertIsNone(engine.proc)
                self.assertEqual(engine.phase, "stopped")
