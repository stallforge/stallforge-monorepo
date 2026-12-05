#!/usr/bin/env python3
# UNTESTED DRAFT
"""Independent reference implementation of RULES.md using Python's decimal module and integers.

It shares no code with money.mjs. Usage:
  python3 reference_decimal.py --check vectors.json     compare every vector with its expected values
  python3 reference_decimal.py --calc carts.json        print the computed result of every cart as JSON
"""
import argparse
import json
import sys
from decimal import Context, Decimal, ROUND_HALF_EVEN, ROUND_HALF_UP

CONTEXT = Context(prec=200)
EXPONENTS = {"JPY": 0, "KRW": 0, "USD": 2, "EUR": 2, "GBP": 2, "CHF": 2, "KWD": 3, "BHD": 3, "OMR": 3}
ROUNDING = {"half_up": ROUND_HALF_UP, "half_even": ROUND_HALF_EVEN}


def minor(value):
    if not isinstance(value, str) or not value.isascii() or not value.isdigit():
        raise ValueError("amounts must be strings of decimal digits")
    return int(value)


def rounded(numerator, denominator, mode):
    """Round numerator / denominator (non-negative) to an integer with the named mode."""
    if mode not in ROUNDING:
        raise ValueError("unknown rounding mode " + str(mode))
    if numerator < 0 or denominator <= 0:
        raise ValueError("rounded needs numerator >= 0 and denominator > 0")
    quotient = CONTEXT.divide(Decimal(numerator), Decimal(denominator))
    return int(quotient.quantize(Decimal(1), rounding=ROUNDING[mode], context=CONTEXT))


def allocate(total, weights):
    """Largest remainder allocation; total is capped at the sum of the weights."""
    weight_sum = sum(weights)
    if weight_sum == 0:
        return [0 for _ in weights]
    capped = min(total, weight_sum)
    shares = [capped * w // weight_sum for w in weights]
    remainders = [capped * w % weight_sum for w in weights]
    leftover = capped - sum(shares)
    ranked = sorted(range(len(weights)), key=lambda i: (-remainders[i], i))
    for i in ranked[:leftover]:
        shares[i] += 1
    return shares


def compute_lines(cart):
    mode = cart.get("rounding_mode") or "half_up"
    policy = cart.get("inclusive_policy")
    if policy not in (None, "keep_gross", "keep_net"):
        raise ValueError("unknown inclusive policy")
    if "exponent" in cart and EXPONENTS.get(cart["currency"]) != cart["exponent"]:
        raise ValueError("currency and exponent disagree")
    rows = []
    for line in cart["lines"]:
        if line.get("free_shipping") and line["kind"] != "shipping":
            raise ValueError("free_shipping is only valid on a shipping line")
        if not isinstance(line["qty"], int) or isinstance(line["qty"], bool) or line["qty"] < 0:
            raise ValueError("qty must be a non-negative integer")
        subtotal = minor(line["unit_price_minor"]) * line["qty"]
        discount = 0
        if line.get("discount_pct_bp") is not None:
            discount += rounded(subtotal * line["discount_pct_bp"], 10000, mode)
        if line.get("free_shipping"):
            discount += subtotal
        rows.append({"line": line, "subtotal": subtotal, "discount": min(discount, subtotal)})
    fixed = cart.get("order_discount_fixed_minor")
    if fixed is not None:
        targets = [r for r in rows if r["line"]["kind"] == "item"]
        shares = allocate(minor(fixed), [r["subtotal"] for r in targets])
        for r, share in zip(targets, shares):
            r["discount"] = min(r["discount"] + share, r["subtotal"])
    results = []
    for r in rows:
        line = r["line"]
        taxable = r["subtotal"] - r["discount"]
        rate = line["rate_bp"]
        if policy is None:
            tax = rounded(taxable * rate, 10000, mode)
            total = taxable + tax
        elif policy == "keep_gross":
            tax = rounded(taxable * rate, 10000 + rate, mode)
            total = taxable
        else:
            origin = line.get("origin_rate_bp")
            if origin is None:
                origin = rate
            net = taxable - rounded(taxable * origin, 10000 + origin, mode)
            tax = rounded(net * rate, 10000, mode)
            total = net + tax
        results.append({"id": line["id"], "qty": line["qty"], "subtotal": r["subtotal"], "discount": r["discount"],
                        "taxable": taxable, "tax": tax, "total": total})
    return results


def compute(cart):
    mode = cart.get("rounding_mode") or "half_up"
    lines = compute_lines(cart)
    out_lines = {}
    for l in lines:
        out_lines[l["id"]] = {k: str(l[k]) for k in ("subtotal", "discount", "taxable", "tax", "total")}
    order = {
        "subtotal": str(sum(l["subtotal"] for l in lines)),
        "discount_total": str(sum(l["discount"] for l in lines)),
        "tax_total": str(sum(l["tax"] for l in lines)),
        "grand_total": str(sum(l["total"] for l in lines)),
    }
    by_id = {l["id"]: l for l in lines}
    refunded = {}
    paid = {}
    refunds = []
    for event in cart.get("refund_events") or []:
        event_lines = {}
        event_total = 0
        event_tax = 0
        for line_id, quantity in event.items():
            line = by_id[line_id]
            if not isinstance(quantity, int) or isinstance(quantity, bool) or quantity < 0:
                raise ValueError("refund quantity must be a non-negative integer")
            refunded[line_id] = refunded.get(line_id, 0) + quantity
            if refunded[line_id] > line["qty"]:
                raise ValueError("refund exceeds the line quantity")
            cum_total = rounded(line["total"] * refunded[line_id], line["qty"], mode)
            cum_tax = rounded(line["tax"] * refunded[line_id], line["qty"], mode)
            before_total, before_tax = paid.get(line_id, (0, 0))
            event_lines[line_id] = {"total": str(cum_total - before_total), "tax": str(cum_tax - before_tax)}
            paid[line_id] = (cum_total, cum_tax)
            event_total += cum_total - before_total
            event_tax += cum_tax - before_tax
        refunds.append({"lines": event_lines, "total": str(event_total), "tax": str(event_tax)})
    return {"lines": out_lines, "order": order, "refunds": refunds}


def safe_compute(cart):
    try:
        return compute(cart)
    except Exception as error:  # reported as a mismatch by the caller
        return {"error": type(error).__name__ + ": " + str(error)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", metavar="VECTORS")
    parser.add_argument("--calc", metavar="CARTS")
    args = parser.parse_args()
    if bool(args.check) == bool(args.calc):
        parser.error("give exactly one of --check or --calc")
    if args.calc:
        with open(args.calc, encoding="utf-8") as handle:
            carts = json.load(handle)
        json.dump([{"id": c.get("id"), "result": safe_compute(c)} for c in carts], sys.stdout)
        sys.stdout.write("\n")
        return 0
    with open(args.check, encoding="utf-8") as handle:
        vectors = json.load(handle)
    mismatches = 0
    for vector in vectors:
        result = safe_compute(vector)
        if result != vector["expected"]:
            mismatches += 1
            print("MISMATCH " + str(vector.get("id")))
            print("  expected: " + json.dumps(vector["expected"], sort_keys=True))
            print("  got:      " + json.dumps(result, sort_keys=True))
    print(str(len(vectors)) + " vectors checked, " + str(mismatches) + " mismatches")
    return 1 if mismatches else 0


if __name__ == "__main__":
    sys.exit(main())