"""Build the THREADLINE static GitHub Pages analytical workbench.

Deterministically seeds a fresh temporary SQLite database (never mutating the
local `backend/threadline.db`), applies Tableau SQL views, runs all canonical
backend analytics/experiment/feedback/SQL services, anonymizes review records
(stripping `user_name`, `user_id`, and `email`), exports 6 compact strict RFC 8259
JSON snapshots into `docs/data/`, copies `static_site/` assets and deliverables
into `docs/`, writes `docs/.nojekyll`, and validates every generated artifact.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import os
import shutil
import sys
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
BACKEND_DIR = ROOT / "backend"
STATIC_SRC = ROOT / "static_site"
DELIVERABLES_DIR = ROOT / "deliverables"
DOCS_DIR = ROOT / "docs"
DATA_OUT = DOCS_DIR / "data"
ASSETS_OUT = DOCS_DIR / "assets"
DOWNLOADS_OUT = ASSETS_OUT / "downloads"
FIGURES_OUT = DOCS_DIR / "figures"

FORBIDDEN_KEYS = {"user_name", "user_id", "email"}

FUNNEL_STEPS = [
    ("homepage_viewed", "1. Homepage Visit", False),
    ("search_submitted", "2. Search Submitted", False),
    ("search_result_clicked", "3. Search Result Clicked", False),
    ("product_viewed", "4. Product Viewed (PDP)", False),
    ("wishlist_added", "5. Added to Wishlist", True),
    ("add_to_cart", "6. Added to Bag", False),
    ("checkout_started", "7. Checkout Started", False),
    ("order_placed", "8. Purchase Completed", False),
]

TABLE_LINEAGE = [
    ("Core Table", "users", "Customer accounts, personas, preferred sizes, channels & cohorts."),
    ("Core Table", "categories", "6 curated fashion categories with editorial taglines."),
    ("Core Table", "products", "24 SKUs with prices, fabrics, fit profiles, tags & return rates."),
    ("Core Table", "sessions", "User sessions tagged with device, channel & A/B variant."),
    ("Core Table", "searches", "Search queries, result counts, clicks, bag/order conversions."),
    ("Core Table", "events", "8-step behavioral event telemetry stream."),
    ("Core Table", "carts", "Active wishlist and shopping bag records."),
    ("Core Table", "orders", "Completed demo orders with attribution & variant."),
    ("Core Table", "order_items", "SKU-level order line items, size, color & unit price."),
    ("Core Table", "reviews", "Verified buyer ratings, fit feedback & complaint taxonomy."),
    ("Core Table", "experiments", "A/B test definitions, hypotheses & target sample sizes."),
    ("Core Table", "experiment_assignments", "Deterministic SHA-256 bucketing & outcome flags."),
    ("Core Table", "roadmap_items", "RICE-scored Agile product backlog items (THRD-101..108)."),
    ("Tableau View", "vw_tableau_daily_funnel", "Daily session funnel breakdown by device, channel & variant."),
    ("Tableau View", "vw_tableau_search_intelligence", "Query-level volume, CTR, zero-result rate & order CVR."),
    ("Tableau View", "vw_tableau_category_merchandising", "Category revenue, PDP views, bag adds & return rates."),
    ("Tableau View", "vw_tableau_feedback_intelligence", "Review sentiment, complaint taxonomy & fit consensus."),
]

DOWNLOAD_FILES = [
    ("deliverables/tableau/extracts/THREADLINE_Tableau_BI_Extracts.xlsx", "THREADLINE_Tableau_BI_Extracts.xlsx"),
    ("deliverables/jira/jira_backlog_import.csv", "jira_backlog_import.csv"),
    ("deliverables/jira/PRD_THREADLINE_Search_and_Fit.md", "PRD_THREADLINE_Search_and_Fit.md"),
    ("deliverables/jira/USER_PERSONAS_AND_JOURNEY_MAP.md", "USER_PERSONAS_AND_JOURNEY_MAP.md"),
]

FIGURE_FILES = [
    ("deliverables/figma/assets/storefront_and_pm_wireframe_sheet.svg", "storefront_and_pm_wireframe_sheet.svg"),
]


def _sanitize(obj: Any) -> Any:
    """Recursively convert NaN/Infinity floats to None and datetimes to ISO strings."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, (dt.datetime, dt.date)):
        return obj.isoformat()
    if isinstance(obj, dict):
        return {str(k): _sanitize(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_sanitize(v) for v in obj]
    return obj


def _strip_pii(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {k: _strip_pii(v) for k, v in obj.items() if k not in FORBIDDEN_KEYS}
    if isinstance(obj, list):
        return [_strip_pii(v) for v in obj]
    return obj


def _write_json(filename: str, payload: Any) -> int:
    clean = _sanitize(payload)
    encoded = json.dumps(clean, allow_nan=False, separators=(",", ":"), ensure_ascii=False)
    out = DATA_OUT / filename
    out.write_text(encoded, encoding="utf-8")
    return len(encoded.encode("utf-8"))


def _assert_no_pii(obj: Any, path: str = "$") -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in FORBIDDEN_KEYS:
                raise AssertionError(f"PII key '{k}' leaked at {path}.{k}")
            _assert_no_pii(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            _assert_no_pii(item, f"{path}[{i}]")


def _reject_constant(token: str) -> Any:
    raise ValueError(f"Non-standard JSON constant detected: {token}")


def _build_session_funnel_cube(db) -> list[dict[str, Any]]:
    from sqlalchemy import text

    rows = db.execute(
        text(
            """
            SELECT
                s.id AS session_id,
                s.device_type,
                s.acquisition_channel,
                s.experiment_variant,
                GROUP_CONCAT(DISTINCT e.event_name) AS events_csv,
                COALESCE(o.rev, 0.0) AS order_rev,
                COALESCE(o.ord_cnt, 0) AS ord_cnt
            FROM sessions s
            LEFT JOIN events e ON e.session_id = s.id
            LEFT JOIN (
                SELECT session_id, SUM(total_amount) AS rev, COUNT(*) AS ord_cnt
                FROM orders
                GROUP BY session_id
            ) o ON o.session_id = s.id
            GROUP BY s.id, s.device_type, s.acquisition_channel, s.experiment_variant, o.rev, o.ord_cnt
            """
        )
    ).mappings().all()

    buckets: dict[tuple[str, str, str], dict[str, Any]] = {}
    for r in rows:
        key = (r["device_type"], r["acquisition_channel"], r["experiment_variant"])
        b = buckets.get(key)
        if b is None:
            b = {
                "device": key[0],
                "channel": key[1],
                "variant": key[2],
                "sessions": 0,
                "orders": 0,
                "revenue": 0.0,
                "steps": {ev: 0 for ev, _, _ in FUNNEL_STEPS},
            }
            buckets[key] = b
        b["sessions"] += 1
        b["orders"] += int(r["ord_cnt"] or 0)
        b["revenue"] += float(r["order_rev"] or 0.0)
        ev_set = set((r["events_csv"] or "").split(","))
        for ev, _, _ in FUNNEL_STEPS:
            if ev in ev_set:
                b["steps"][ev] += 1

    out = []
    for b in sorted(buckets.values(), key=lambda x: (x["device"], x["channel"], x["variant"])):
        b["revenue"] = round(b["revenue"], 2)
        out.append(b)
    return out


def _build_catalog(db) -> list[dict[str, Any]]:
    from app.models import Category, Product, Review

    cat_map = {c.id: c.name for c in db.query(Category).all()}
    reviews = db.query(Review).all()
    by_prod: dict[str, list[Review]] = defaultdict(list)
    for rv in reviews:
        by_prod[rv.product_id].append(rv)

    products = db.query(Product).order_by(Product.sku.asc()).all()
    catalog = []
    for p in products:
        revs = by_prod.get(p.id, [])
        n = len(revs)
        small = sum(1 for r in revs if r.fit_feedback == "Runs Small")
        tts = sum(1 for r in revs if r.fit_feedback == "True to Size")
        large = sum(1 for r in revs if r.fit_feedback == "Runs Large")
        avg_r = round(sum(r.rating for r in revs) / n, 2) if n > 0 else round(float(p.rating_avg or 0.0), 2)
        catalog.append(
            {
                "id": p.id,
                "sku": p.sku,
                "title": p.title,
                "subtitle": p.subtitle,
                "brand": p.brand,
                "category_id": p.category_id,
                "category_name": cat_map.get(p.category_id, p.category_id),
                "subcategory": p.subcategory,
                "price": round(float(p.price), 2),
                "original_price": round(float(p.original_price), 2),
                "discount_pct": int(p.discount_pct),
                "fabric": p.fabric,
                "fit_profile": p.fit_profile,
                "occasion": p.occasion,
                "primary_color": p.primary_color,
                "available_sizes": json.loads(p.available_sizes_json or "[]"),
                "search_tags": p.search_tags,
                "return_rate_pct": round(float(p.return_rate_pct), 1),
                "review_count": n,
                "avg_rating": avg_r,
                "runs_small_cnt": small,
                "true_to_size_cnt": tts,
                "runs_large_cnt": large,
                "runs_small_pct": round((small / n) * 100.0, 1) if n > 0 else 0.0,
                "true_to_size_pct": round((tts / n) * 100.0, 1) if n > 0 else 0.0,
                "runs_large_pct": round((large / n) * 100.0, 1) if n > 0 else 0.0,
            }
        )
    return catalog


def _build_methodology_markdown(notice: str, stat_note: str, roadmap_formula: str, kpis: dict[str, Any]) -> str:
    return "\n".join(
        [
            "# THREADLINE — Fashion Discovery & CX Intelligence Brief",
            "",
            f"**Baseline Snapshot:** {kpis['total_sessions']} sessions · {kpis['total_orders']} orders · "
            f"₹{kpis['gross_revenue_inr']:,.0f} gross revenue · {kpis['search_volume']} searches · "
            f"{kpis['active_users_mau']} MAU",
            "",
            "## Synthetic Dataset & Static Snapshot Disclosure",
            "",
            notice,
            "",
            "This GitHub Pages workbench serves **pre-computed static JSON snapshots** generated from a "
            "fresh, deterministically seeded SQLite database inside `build_static_site.py`. "
            "No FastAPI backend, PostgreSQL database, Mixpanel token, or Gemini API key is required at runtime.",
            "",
            "## Experimentation Statistical Methodology",
            "",
            stat_note,
            "",
            "## RICE Prioritization Formula",
            "",
            f"`{roadmap_formula}`",
            "",
            "## GenAI Feedback Synthesis Transparency",
            "",
            "In static/offline mode (`GEMINI_API_KEY` unset), recurring pain-point synthesis uses the "
            "repository's deterministic SQL evidence engine (`deterministic-rule-trace-v1`), linking every "
            "insight to exact `review_id` records with zero hallucinated quotes. All customer names, emails, "
            "and user IDs are stripped from the exported JSON.",
            "",
        ]
    )


def build() -> dict[str, int]:
    """Generate the complete static THREADLINE workbench into docs/."""
    DATA_OUT.mkdir(parents=True, exist_ok=True)
    ASSETS_OUT.mkdir(parents=True, exist_ok=True)
    DOWNLOADS_OUT.mkdir(parents=True, exist_ok=True)
    FIGURES_OUT.mkdir(parents=True, exist_ok=True)

    # Ensure backend imports resolve to the clean temporary SQLite file.
    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))

    prev_db_url = os.environ.get("DATABASE_URL")
    with tempfile.TemporaryDirectory(prefix="threadline_static_") as td:
        tmp_db = Path(td) / "threadline_build.db"
        os.environ["DATABASE_URL"] = f"sqlite:///{tmp_db.as_posix()}"

        # Force fresh module state if build() is called more than once in a process.
        for mod_name in list(sys.modules.keys()):
            if mod_name == "app" or mod_name.startswith("app."):
                del sys.modules[mod_name]

        from sqlalchemy import text
        from app.database import Base, SessionLocal, apply_sql_views, engine
        from app.models import RoadmapItem
        from app.seed import SYNTHETIC_DATASET_NOTICE, seed_database
        from app.services.analytics_service import (
            NAMED_SQL_QUERIES,
            execute_named_sql_query,
            get_cohort_retention,
            get_funnel_analytics,
            get_overview_metrics,
            get_search_intelligence,
        )
        from app.services.experiment_service import list_experiments_with_stats
        from app.services.genai_service import (
            generate_genai_feedback_intelligence,
            get_feedback_overview,
        )

        Base.metadata.create_all(bind=engine)
        db = SessionLocal()
        try:
            seed_database(db)
            apply_sql_views()

            built_at_utc = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

            # Gather table counts for lineage.
            table_counts: dict[str, int | None] = {}
            for layer, name, _desc in TABLE_LINEAGE:
                if layer == "Core Table":
                    table_counts[name] = int(db.execute(text(f'SELECT COUNT(*) FROM "{name}"')).fetchone()[0])
                else:
                    table_counts[name] = None

            overview = get_overview_metrics(db)
            cohorts = get_cohort_retention(db)
            funnel_default = get_funnel_analytics(db)
            session_funnel_cube = _build_session_funnel_cube(db)
            search_intel = get_search_intelligence(db)
            experiments = list_experiments_with_stats(db)
            fb_raw = get_feedback_overview(db)
            # Fetch ALL 96 anonymized reviews (get_feedback_overview defaults to 50).
            from app.models import Category, Product, Review, User
            cat_map = {c.id: c.name for c in db.query(Category).all()}
            prod_map = {p.id: p for p in db.query(Product).all()}
            user_persona = {u.id: u.persona_segment for u in db.query(User).all()}
            all_reviews = []
            for rv in db.query(Review).order_by(Review.created_at.desc()).all():
                prod = prod_map.get(rv.product_id)
                all_reviews.append(
                    {
                        "id": rv.id,
                        "product_id": rv.product_id,
                        "product_sku": prod.sku if prod else rv.product_id,
                        "product_title": prod.title if prod else rv.product_id,
                        "category_id": prod.category_id if prod else "",
                        "category_name": cat_map.get(prod.category_id, "") if prod else "",
                        "persona_segment": user_persona.get(rv.user_id, "Shopper"),
                        "rating": int(rv.rating),
                        "title": rv.title,
                        "comment_text": rv.comment_text,
                        "sentiment": rv.sentiment,
                        "complaint_category": rv.complaint_category,
                        "fit_feedback": rv.fit_feedback,
                        "verified_purchase": bool(rv.verified_purchase),
                        "helpful_votes": int(rv.helpful_votes or 0),
                        "created_at": rv.created_at.strftime("%Y-%m-%d") if rv.created_at else "",
                    }
                )
            genai_intel = _strip_pii(generate_genai_feedback_intelligence(db))
            catalog = _build_catalog(db)

            # Roadmap items
            rm_items = []
            for it in db.query(RoadmapItem).order_by(RoadmapItem.rice_score.desc()).all():
                rm_items.append(
                    {
                        "id": it.id,
                        "jira_key": it.jira_key,
                        "epic_name": it.epic_name,
                        "title": it.title,
                        "problem_evidence": it.problem_evidence,
                        "user_story": it.user_story,
                        "acceptance_criteria": json.loads(it.acceptance_criteria_json or "[]"),
                        "reach_score": int(it.reach_score),
                        "impact_score": float(it.impact_score),
                        "confidence_pct": int(it.confidence_pct),
                        "effort_person_weeks": float(it.effort_person_weeks),
                        "rice_score": float(it.rice_score),
                        "customer_impact": it.customer_impact,
                        "business_impact": it.business_impact,
                        "status": it.status,
                        "sprint": it.sprint,
                        "owner": it.owner,
                    }
                )

            # 9 named SQL queries
            sql_queries = []
            for q_key in NAMED_SQL_QUERIES:
                res = execute_named_sql_query(db, q_key)
                sql_queries.append(
                    {
                        "key": q_key,
                        "title": res["title"],
                        "description": res["description"],
                        "sql": res["sql"],
                        "columns": res["columns"],
                        "row_count": res["row_count"],
                        "rows": _strip_pii(res["rows"][:50]),
                    }
                )

            # 4 Tableau views
            tableau_specs = [
                ("vw_tableau_daily_funnel", "Daily session funnel & conversion breakdown by device, channel, and variant."),
                ("vw_tableau_search_intelligence", "Query-level volume, CTR, zero-result rate, and search-to-order conversion."),
                ("vw_tableau_category_merchandising", "SKU & category gross revenue, PDP views, Add-to-Carts, and return rates."),
                ("vw_tableau_feedback_intelligence", "Customer review sentiment, complaint taxonomy, and buyer fit consensus."),
            ]
            tableau_views = []
            for v_name, v_desc in tableau_specs:
                v_rows = [dict(r) for r in db.execute(text(f'SELECT * FROM "{v_name}" LIMIT 40')).mappings().all()]
                v_cols = list(v_rows[0].keys()) if v_rows else []
                tableau_views.append(
                    {
                        "name": v_name,
                        "description": v_desc,
                        "columns": v_cols,
                        "row_count": len(v_rows),
                        "rows": _strip_pii(v_rows),
                    }
                )

            devices = sorted({r["device"] for r in session_funnel_cube})
            channels = sorted({r["channel"] for r in session_funnel_cube})
            variants = sorted({r["variant"] for r in session_funnel_cube})

            stat_note = (
                "Two-proportion Z-test (two-tailed, alpha = 0.05) with unpooled 95% confidence intervals "
                "for absolute lift. Experiments below target sample size are flagged as Exploratory."
            )
            roadmap_formula = "RICE = (Reach × Impact × (Confidence % / 100)) / Effort (Person-Weeks)"

            # Write the 6 JSON snapshots
            metadata_payload = {
                "platform": "THREADLINE — Fashion Discovery & Customer Experience Intelligence",
                "built_at_utc": built_at_utc,
                "synthetic_data_notice": SYNTHETIC_DATASET_NOTICE,
                "total_skus": len(catalog),
                "total_categories": len(overview["category_performance"]),
                "total_sessions": overview["kpis"]["total_sessions"],
                "total_orders": overview["kpis"]["total_orders"],
                "total_reviews": len(all_reviews),
                "filter_options": {
                    "devices": devices,
                    "channels": channels,
                    "variants": variants,
                },
                "table_lineage": [
                    {"layer": layer, "name": name, "rows": table_counts[name], "description": desc}
                    for layer, name, desc in TABLE_LINEAGE
                ],
                "downloads": [
                    {"label": "Tableau BI Extracts Pack (Excel)", "href": "./assets/downloads/THREADLINE_Tableau_BI_Extracts.xlsx", "format": "XLSX"},
                    {"label": "Jira Backlog Import (CSV)", "href": "./assets/downloads/jira_backlog_import.csv", "format": "CSV"},
                    {"label": "PRD: Search & Fit Intelligence (MD)", "href": "./assets/downloads/PRD_THREADLINE_Search_and_Fit.md", "format": "MD"},
                    {"label": "Personas & Journey Map (MD)", "href": "./assets/downloads/USER_PERSONAS_AND_JOURNEY_MAP.md", "format": "MD"},
                ],
            }

            overview_payload = {
                "kpis": overview["kpis"],
                "feature_adoption": overview["feature_adoption"],
                "daily_trend": overview["daily_trend"],
                "category_performance": overview["category_performance"],
                "persona_segments": overview["persona_segments"],
                "cohorts": cohorts,
                "integrations": overview["integrations"],
            }

            funnel_search_payload = {
                "funnel_steps_meta": [
                    {"event_name": ev, "label": lbl, "is_micro": micro}
                    for ev, lbl, micro in FUNNEL_STEPS
                ],
                "funnel_default": funnel_default,
                "session_funnel_cube": session_funnel_cube,
                "search": search_intel,
            }

            experiments_payload = {
                "statistical_method_note": stat_note,
                "experiments": experiments,
            }

            feedback_catalog_payload = {
                "feedback": {
                    "summary": fb_raw["summary"],
                    "complaint_categories": fb_raw["complaint_categories"],
                    "category_complaint_matrix": fb_raw["category_complaint_matrix"],
                    "sentiment_trend": fb_raw["sentiment_trend"],
                    "reviews": all_reviews,
                    "genai_intelligence": genai_intel,
                },
                "catalog": catalog,
            }

            roadmap_sql_payload = {
                "roadmap_formula": roadmap_formula,
                "roadmap_items": rm_items,
                "sql_queries": sql_queries,
                "tableau_views": tableau_views,
                "governance_caveats": [
                    SYNTHETIC_DATASET_NOTICE,
                    "Static Snapshot Disclosure: This workbench runs entirely in the browser from pre-computed JSON snapshots built from a clean SQLite seed. No live FastAPI, PostgreSQL, Mixpanel, or Gemini API calls are made.",
                    "Deterministic Evidence Synthesis: Feedback pain-point synthesis uses the repository's deterministic rule/SQL evidence engine (no external LLM API key), linking every finding directly to supporting rev_xxx IDs.",
                    "Statistical Rigor: Only experiments meeting target sample size with p < 0.05 are labeled Statistically Supported Winners. Under-powered tests are explicitly marked Exploratory.",
                    "Privacy & Anonymization: Customer names, emails, and user IDs are stripped from all exported reviews, SQL query previews, and BI views.",
                ],
                "methodology_markdown": _build_methodology_markdown(
                    SYNTHETIC_DATASET_NOTICE, stat_note, roadmap_formula, overview["kpis"]
                ),
            }

            sizes = {
                "metadata.json": _write_json("metadata.json", metadata_payload),
                "overview.json": _write_json("overview.json", overview_payload),
                "funnel_search.json": _write_json("funnel_search.json", funnel_search_payload),
                "experiments.json": _write_json("experiments.json", experiments_payload),
                "feedback_catalog.json": _write_json("feedback_catalog.json", feedback_catalog_payload),
                "roadmap_sql.json": _write_json("roadmap_sql.json", roadmap_sql_payload),
            }
        finally:
            db.close()
            engine.dispose()
            if prev_db_url is None:
                os.environ.pop("DATABASE_URL", None)
            else:
                os.environ["DATABASE_URL"] = prev_db_url

    # Copy static frontend assets
    shutil.copy2(STATIC_SRC / "index.html", DOCS_DIR / "index.html")
    (ASSETS_OUT / "css").mkdir(parents=True, exist_ok=True)
    (ASSETS_OUT / "js").mkdir(parents=True, exist_ok=True)
    shutil.copy2(STATIC_SRC / "assets" / "css" / "workbench.css", ASSETS_OUT / "css" / "workbench.css")
    shutil.copy2(STATIC_SRC / "assets" / "js" / "workbench.js", ASSETS_OUT / "js" / "workbench.js")

    # Copy deliverables & figures
    for rel_src, dest_name in DOWNLOAD_FILES:
        src = ROOT / rel_src
        if not src.is_file():
            raise FileNotFoundError(f"Missing deliverable: {src}")
        shutil.copy2(src, DOWNLOADS_OUT / dest_name)

    for rel_src, dest_name in FIGURE_FILES:
        src = ROOT / rel_src
        if not src.is_file():
            raise FileNotFoundError(f"Missing figure: {src}")
        shutil.copy2(src, FIGURES_OUT / dest_name)

    (DOCS_DIR / ".nojekyll").write_text("", encoding="utf-8")

    # Strict validation pass
    total_bytes = sum(sizes.values())
    for fname in sizes:
        raw = (DATA_OUT / fname).read_text(encoding="utf-8")
        parsed = json.loads(raw, parse_constant=_reject_constant)
        _assert_no_pii(parsed, fname)

    print("THREADLINE static site built successfully into docs/")
    for fname, size in sizes.items():
        print(f"  docs/data/{fname}: {size / 1024:.1f} KB")
    print(f"  TOTAL JSON PAYLOAD: {total_bytes / 1024:.1f} KB")
    return sizes


if __name__ == "__main__":
    build()
