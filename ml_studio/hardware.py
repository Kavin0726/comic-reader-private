"""Real-time hardware and PyTorch device telemetry for Windows Studio."""

from __future__ import annotations

import platform
import subprocess
from pathlib import Path
from typing import Any, Dict, List

import psutil
import torch

from ml_studio.config import load_studio_settings

_CACHED_GPU_ADAPTERS: List[str] | None = None


def _detect_windows_gpu_names() -> List[str]:
    global _CACHED_GPU_ADAPTERS
    if _CACHED_GPU_ADAPTERS is not None:
        return _CACHED_GPU_ADAPTERS
    if platform.system() != "Windows":
        _CACHED_GPU_ADAPTERS = []
        return _CACHED_GPU_ADAPTERS
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).Name"],
            capture_output=True,
            text=True,
            timeout=4,
            check=False,
        )
        _CACHED_GPU_ADAPTERS = [line.strip() for line in out.stdout.splitlines() if line.strip()]
    except Exception:
        _CACHED_GPU_ADAPTERS = []
    return _CACHED_GPU_ADAPTERS


def get_hardware_snapshot() -> Dict[str, Any]:
    vm = psutil.virtual_memory()
    cfg = load_studio_settings()
    storage_path = Path(cfg.storage_root)
    disk = psutil.disk_usage(str(storage_path if storage_path.exists() else Path.cwd()))

    cuda_available = bool(torch.cuda.is_available())
    gpu_info: Dict[str, Any] = {
        "cudaAvailable": cuda_available,
        "deviceCount": int(torch.cuda.device_count()) if cuda_available else 0,
        "activeDeviceName": torch.cuda.get_device_name(0) if cuda_available else "CPU-only runtime",
        "utilizationPct": None,
        "memoryUsedMb": round(torch.cuda.memory_allocated(0) / (1024 * 1024), 1) if cuda_available else 0.0,
        "memoryTotalMb": round(torch.cuda.get_device_properties(0).total_memory / (1024 * 1024), 1) if cuda_available else 0.0,
        "systemAdapters": _detect_windows_gpu_names(),
        "torchBuild": torch.__version__,
    }

    return {
        "os": platform.platform(),
        "cpuCount": psutil.cpu_count(logical=True) or 1,
        "cpuPercent": psutil.cpu_percent(interval=None),
        "ramTotalGb": round(vm.total / (1024**3), 2),
        "ramUsedGb": round(vm.used / (1024**3), 2),
        "ramPercent": vm.percent,
        "diskTotalGb": round(disk.total / (1024**3), 2),
        "diskUsedGb": round(disk.used / (1024**3), 2),
        "diskPercent": disk.percent,
        "gpu": gpu_info,
    }
