#!/usr/bin/env python3
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List


ROOT = Path(__file__).resolve().parents[2]
ROBOT_CLIENT_DIR = ROOT / "CloudApp" / "robot_client"
if str(ROBOT_CLIENT_DIR) not in sys.path:
    sys.path.insert(0, str(ROBOT_CLIENT_DIR))

from order_pipeline import Extraction, LLMOrderParser, PostValidator, ProductSpec, VariantSpec  # type: ignore


def _build_aliases(name: str, explicit_aliases: List[str]) -> List[str]:
    aliases = set(explicit_aliases or [])
    try:
        implicit = PostValidator.__mro__[1]  # no-op, keeps import tools honest
    except Exception:
        implicit = None
    from order_pipeline import RegexExtractor  # type: ignore

    aliases.update(RegexExtractor._build_product_aliases(name, name))
    return sorted([alias for alias in aliases if alias], key=len, reverse=True)


def _build_extraction(payload: Dict[str, Any]) -> Extraction:
    group_buy = payload.get("group_buy") or {}
    products: List[ProductSpec] = []
    for index, item in enumerate(group_buy.get("group_buy_items") or []):
        product = item.get("product") or {}
        name = str(item.get("product_name") or product.get("name") or f"商品{index + 1}").strip()
        code = str(item.get("product_code") or product.get("code") or f"AUTO{index + 1:04d}").strip()
        aliases = _build_aliases(
            name,
            [*(item.get("product_aliases") or []), *(product.get("aliases") or [])],
        )
        variants = []
        for variant in product.get("product_variants") or []:
            variant_name = str(variant.get("name") or "").strip()
            if not variant_name:
                continue
            price = variant.get("effective_group_price", variant.get("group_price"))
            try:
                parsed_price = float(price) if price is not None else 0.0
            except Exception:
                parsed_price = 0.0
            variants.append(VariantSpec(name=variant_name, price=parsed_price))
        products.append(ProductSpec(code=code, name=name, aliases=aliases, variants=variants))

    seq_lines = payload.get("seq_lines") or []
    solitaire_text = "\n".join(str(line.get("raw_line") or "").strip() for line in seq_lines if str(line.get("raw_line") or "").strip())
    extraction = Extraction(
        group_code=str(group_buy.get("code") or payload.get("group_buy_code") or "").strip(),
        products=products,
        solitaire_text=solitaire_text,
        raw_content=str(payload.get("raw_text") or ""),
        single_product=len(products) == 1,
    )
    return extraction


def _fallback_orders(payload: Dict[str, Any]) -> Dict[str, Any]:
    orders = []
    for line in payload.get("seq_lines") or []:
        raw_line = str(line.get("raw_line") or "").strip()
        normalized_line = str(line.get("normalized_line") or raw_line).strip()
        if not raw_line:
            continue
        content = raw_line
        if "." in raw_line:
            content = raw_line.split(".", 1)[1].strip()
        parts = content.rsplit(" ", 1)
        buyer = parts[0].strip() if len(parts) == 2 else content
        qty = 1.0
        if len(parts) == 2:
            try:
                qty = float(parts[1])
            except Exception:
                qty = 1.0
        orders.append(
            {
                "seq": int(line.get("seq_hint") or 0),
                "buyer": buyer or "unknown",
                "items": [],
                "raw_line": raw_line,
                "normalized_line": normalized_line,
                "_source": "python_bridge_fallback",
                "quantity": qty,
            }
        )
    return {"orders": orders, "skipped": [], "mode": "fallback"}


def main() -> int:
    payload = json.load(sys.stdin)
    extraction = _build_extraction(payload)
    use_llm = bool(payload.get("use_llm", True))

    if use_llm and not os.environ.get("OPENAI_API_KEY"):
        result = _fallback_orders(payload)
        result["warning"] = "OPENAI_API_KEY missing; used fallback"
        json.dump(result, sys.stdout, ensure_ascii=False)
        return 0

    if not use_llm:
        result = _fallback_orders(payload)
        result["warning"] = "LLM disabled; used fallback"
        json.dump(result, sys.stdout, ensure_ascii=False)
        return 0

    parser = LLMOrderParser(api_key=os.environ.get("OPENAI_API_KEY"))
    validator = PostValidator()
    llm_result = parser.parse(extraction)
    validated = validator.validate(llm_result, extraction)
    validated["mode"] = "llm"
    json.dump(validated, sys.stdout, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
