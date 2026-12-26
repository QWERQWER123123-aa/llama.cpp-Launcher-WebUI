"""Sample the machine independently of dashboard connections."""
import asyncio
import platform
from collections import deque

import psutil
import pynvml as nv


def cpu_name():
    if platform.system() == "Windows":
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                            r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
            return winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    return platform.processor() or platform.machine()


class Monitor:
    def __init__(self):
        self.history = deque(maxlen=40)
        self.cpu = cpu_name()
        self.gpu = None
        self.device = None
        self.nvml = False
        try:
            nv.nvmlInit()
            self.nvml = True
            self.device = nv.nvmlDeviceGetHandleByIndex(0)
            self.gpu = nv.nvmlDeviceGetName(self.device)
        except nv.NVMLError:
            pass
        psutil.cpu_percent()

    def sample(self):
        mem = psutil.virtual_memory()
        sample = dict(cpu=psutil.cpu_percent(), memory=round(100 * (1 - mem.available / mem.total), 2),
                      ramUsed=mem.total - mem.available, ramTotal=mem.total,
                      gpu=None, vram=None, vramUsed=None, vramTotal=None)
        if self.device:
            try:
                v = nv.nvmlDeviceGetMemoryInfo(self.device)
                sample.update(vramUsed=v.used, vramTotal=v.total,
                              vram=round(100 * v.used / v.total, 2))
            except nv.NVMLError:
                pass
            try:
                sample["gpu"] = nv.nvmlDeviceGetUtilizationRates(self.device).gpu
            except nv.NVMLError:
                pass
        self.history.append(sample)

    async def run(self):
        try:
            await asyncio.sleep(.2)
            while True:
                self.sample()
                await asyncio.sleep(1)
        finally:
            if self.nvml:
                nv.nvmlShutdown()

    def snapshot(self):
        return dict(cpu=self.cpu, gpu=self.gpu, history=list(self.history))
