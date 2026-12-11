"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

interface QuotaDetail {
  currentUsed?: number;
  maxLimit?: number;
  resetDate?: string;
  roadmapId?: string;
}

const number = new Intl.NumberFormat();

/** Opens when a roadmap's token budget is exhausted or restricted */
export function QuotaExhaustedModal() {
  const [detail, setDetail] = useState<QuotaDetail | null>(null);

  useEffect(() => {
    const handleExceeded = (e: Event) => setDetail((e as CustomEvent<QuotaDetail>).detail ?? {});
    window.addEventListener("roadmap-token-quota-exceeded", handleExceeded);
    return () => window.removeEventListener("roadmap-token-quota-exceeded", handleExceeded);
  }, []);

  const close = () => setDetail(null);
  const billingHref = detail?.roadmapId ? `/billing?topup=${encodeURIComponent(detail.roadmapId)}` : "/billing";

  return (
    <Dialog open={detail !== null} onOpenChange={close}>
      <DialogContent className="sm:max-w-md" role="alertdialog" aria-modal="true" aria-label="Roadmap token budget reached">
        <DialogHeader>
          <DialogTitle>This roadmap&rsquo;s token budget is full</DialogTitle>
          <DialogDescription className="pt-2 text-sm!">
            {detail?.maxLimit === 0
              ? "Free AI generation is restricted on this account. Confirm your email or unlock a roadmap tier via Google Pay. "
              : detail?.currentUsed !== undefined && detail.maxLimit !== undefined
              ? `You have used ${number.format(detail.currentUsed)} of ${number.format(detail.maxLimit)} tokens allocated for this roadmap. `
              : "There aren't enough tokens left on this roadmap. "}
            Lessons you already opened stay accessible forever.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4 gap-2">
          <Link href={billingHref} onClick={close}>
            <Button type="button" variant="orange">
              Top up with Google Pay
            </Button>
          </Link>
          <Button type="button" variant="ghost" onClick={close}>
            OK
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
