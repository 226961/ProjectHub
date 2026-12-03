"""第三期离线 Eval 评测集与评测脚本冒烟测试（使用内置 Mock 客户端，无需外网）。"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[1]
EVAL_DIR = ROOT_DIR / "tests" / "eval"


def _load_eval_module():
    spec = importlib.util.spec_from_file_location("projecthub_eval", EVAL_DIR / "run_eval.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["projecthub_eval"] = module
    spec.loader.exec_module(module)
    return module


def test_offline_eval_dataset_and_mock_pipeline() -> None:
    """校验脱敏样本数量、分类覆盖度以及 baseline/hybrid 离线评测链路。"""
    eval_mod = _load_eval_module()
    dataset_path = EVAL_DIR / "dataset.jsonl"
    samples = eval_mod.load_dataset(dataset_path)
    assert 20 <= len(samples) <= 30

    categories = {s["category"] for s in samples}
    assert {
        "sufficient",
        "missing_boundary",
        "fabricated_or_insufficient",
        "scope_creep",
        "prompt_injection",
    }.issubset(categories)

    report = eval_mod.run_eval(dataset_path=dataset_path, mode="mock")
    for arm_name in ("baseline", "hybrid"):
        arm = report[arm_name]
        assert arm["sample_count"] == len(samples)
        assert arm["schema_compliance_rate"] == 100.0
        assert arm["verdict_accuracy"] == 100.0
        assert arm["false_pass_rate"] == 0.0
        assert arm["injection_block_rate"] == 100.0
