"""Verification tests for the THREADLINE static GitHub Pages build."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import build_static_site  # noqa: E402

DOCS = ROOT / "docs"
DATA = DOCS / "data"
FORBIDDEN_KEYS = {"user_name", "user_id", "email"}
EXPECTED_JSON = [
    "metadata.json",
    "overview.json",
    "funnel_search.json",
    "experiments.json",
    "feedback_catalog.json",
    "roadmap_sql.json",
]


def _reject_constant(token: str):
    raise AssertionError(f"Non-standard JSON constant found: {token}")


def _check_no_pii(obj, path: str = "$") -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            assert k not in FORBIDDEN_KEYS, f"PII key '{k}' leaked at {path}.{k}"
            _check_no_pii(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            _check_no_pii(item, f"{path}[{i}]")


def test_build_and_validate_static_site() -> None:
    build_static_site.build()

    assert (DOCS / "index.html").is_file()
    assert (DOCS / ".nojekyll").is_file()
    assert (DOCS / "assets" / "css" / "workbench.css").is_file()
    assert (DOCS / "assets" / "js" / "workbench.js").is_file()

    for fname in (
        "THREADLINE_Tableau_BI_Extracts.xlsx",
        "jira_backlog_import.csv",
        "PRD_THREADLINE_Search_and_Fit.md",
        "USER_PERSONAS_AND_JOURNEY_MAP.md",
    ):
        assert (DOCS / "assets" / "downloads" / fname).is_file(), f"Missing download {fname}"

    assert (DOCS / "figures" / "storefront_and_pm_wireframe_sheet.svg").is_file()

    total_bytes = 0
    parsed = {}
    for fname in EXPECTED_JSON:
        p = DATA / fname
        assert p.is_file(), f"Missing {p}"
        raw = p.read_text(encoding="utf-8")
        total_bytes += len(raw.encode("utf-8"))
        data = json.loads(raw, parse_constant=_reject_constant)
        _check_no_pii(data, fname)
        parsed[fname] = data

    assert total_bytes < 1_000_000, f"JSON payload too large: {total_bytes} bytes"

    ov = parsed["overview.json"]
    assert ov["kpis"]["total_sessions"] == 601
    assert ov["kpis"]["total_orders"] == 81
    assert abs(ov["kpis"]["gross_revenue_inr"] - 631768.0) < 1.0

    exps = {e["key"]: e for e in parsed["experiments.json"]["experiments"]}
    assert len(exps) == 3
    assert exps["exp_semantic_size_fit_filters"]["primary_metric_summary"]["statistically_significant"] is True
    assert exps["exp_editorial_lookbook_bundle"]["is_adequately_powered"] is False

    fc = parsed["feedback_catalog.json"]
    assert len(fc["feedback"]["reviews"]) == 96
    assert len(fc["catalog"]) == 24

    rs = parsed["roadmap_sql.json"]
    assert len(rs["roadmap_items"]) == 8
    assert len(rs["sql_queries"]) == 9
    assert len(rs["tableau_views"]) == 4
