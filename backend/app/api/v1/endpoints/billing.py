from fastapi import APIRouter, Depends, HTTPException, Request, status
from typing import Dict, Any
import hashlib
import hmac
import json
from app.core.security import get_current_user_id
from app.services.db import get_supabase_admin
from app.core.config import settings

router = APIRouter()


def _hash_vpa(value: str) -> str:
    pepper = settings.RISK_HASH_PEPPER or settings.SUPABASE_SERVICE_ROLE_KEY or "daari-dev-fallback-pepper"
    return hmac.new(pepper.encode("utf-8"), f"upi:{value.strip().lower()}".encode("utf-8"), hashlib.sha256).hexdigest()[:48]


def _verify_razorpay_signature(raw_body: bytes, signature: str, secret: str) -> bool:
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.lower(), signature.strip().lower())


@router.get("/status", response_model=Dict[str, Any])
def get_billing_status(
    user_id: str = Depends(get_current_user_id),
):
    supabase = get_supabase_admin()
    profile_res = supabase.table("profiles").select("free_roadmap_claimed").eq("id", user_id).limit(1).execute()
    orders_res = (
        supabase.table("roadmap_orders")
        .select("id, tier, token_budget, amount_paise, purpose, status, created_at")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .limit(10)
        .execute()
    )
    free_available = not bool(profile_res.data[0].get("free_roadmap_claimed")) if profile_res.data else True
    return {
        "free_roadmap_available": free_available,
        "orders": orders_res.data or [],
        "gpay_configured": bool(settings.RAZORPAY_KEY_ID and settings.RAZORPAY_KEY_SECRET),
    }


@router.post("/gpay/webhook")
async def razorpay_webhook(request: Request):
    """
    Verifies Razorpay webhook signatures (X-Razorpay-Signature), marks roadmap orders
    as paid, applies topups, and records hashed VPA signals for Sybil detection.
    """
    if not settings.RAZORPAY_WEBHOOK_SECRET:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="RAZORPAY_WEBHOOK_SECRET is not configured",
        )

    sig = request.headers.get("x-razorpay-signature")
    if not sig:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing x-razorpay-signature header")

    raw_body = await request.body()
    if not _verify_razorpay_signature(raw_body, sig, settings.RAZORPAY_WEBHOOK_SECRET):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid Razorpay webhook signature")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid webhook payload")

    event = payload.get("event", "")
    if event in ("payment.captured", "qr_code.credited"):
        p_entity = payload.get("payload", {}).get("payment", {}).get("entity", {}) or {}
        qr_entity = payload.get("payload", {}).get("qr_code", {}).get("entity", {}) or {}
        payment_id = p_entity.get("id")
        order_id = (
            p_entity.get("order_id")
            or (p_entity.get("notes") or {}).get("razorpay_order_id")
            or (qr_entity.get("notes") or {}).get("razorpay_order_id")
        )
        qr_id = qr_entity.get("id")
        if payment_id and (order_id or qr_id):
            supabase = get_supabase_admin()
            q = supabase.table("roadmap_orders").select("id, user_id, purpose, roadmap_id, status")
            q = q.eq("razorpay_order_id", order_id) if order_id else q.eq("razorpay_qr_id", qr_id)
            res = q.limit(1).execute()
            if res.data:
                order = res.data[0]
                vpa = p_entity.get("vpa")
                vpa_hash = _hash_vpa(vpa) if vpa else _hash_vpa(payment_id)
                if order.get("status") in ("created", "expired"):
                    supabase.table("roadmap_orders").update({
                        "status": "paid",
                        "razorpay_payment_id": payment_id,
                        "payer_vpa_hash": vpa_hash,
                    }).eq("id", order["id"]).execute()
                    try:
                        supabase.table("security_risk_profiles").upsert({
                            "user_id": order["user_id"],
                            "payment_fp_hash": vpa_hash,
                        }, on_conflict="user_id").execute()
                    except Exception:
                        pass
                    if order.get("purpose") == "topup" and order.get("roadmap_id"):
                        supabase.rpc("apply_paid_topup_order", {"p_order_id": order["id"]}).execute()

    return {"status": "received"}
