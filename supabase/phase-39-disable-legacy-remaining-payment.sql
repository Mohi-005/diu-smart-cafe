/* ============================================================================
   PHASE 39: DISABLE LEGACY REMAINING PAYMENT RPC
   ----------------------------------------------------------------------------
   Additive, idempotent security hardening migration.

   Retires direct client/authenticated execution of the obsolete legacy RPC:
     public.mark_remaining_payment_paid(uuid, public.payment_method, text)

   Rationale:
   - Phase 38 (`phase-38-order-payment-lifecycle.sql`) introduced the supported
     remaining-payment confirmation workflow:
       * Student submission: `submit_student_remaining_payment`
       * Shopkeeper confirm: `confirm_remaining_payment_received`
       * Shopkeeper reject:  `reject_remaining_payment`
   - The legacy RPC allowed marking a ready order's remaining payment directly
     as `paid` without Phase 38's submission/confirmation state machine,
     audit fields (`confirmed_by`, `verified_at`), cashout fee fields,
     `fully_paid_at` / `bill_slip_ready_at` timestamps, or Nagad retirement.

   Safety:
   - Does NOT drop or alter the existing function definition.
   - Guarded by `to_regprocedure(...)` so it succeeds cleanly even when the
     legacy function is absent.
   - Revokes EXECUTE from `PUBLIC`, `anon`, and `authenticated`.
   - Preserves `service_role` EXECUTE privilege unchanged.
   - Local migration file ONLY. Do NOT apply without explicit approval.
   - Does NOT modify Phase 38 or any prior migration.
   ============================================================================ */

DO $$
DECLARE
  v_legacy_fn regprocedure;
BEGIN
  v_legacy_fn := to_regprocedure(
    'public.mark_remaining_payment_paid(uuid, public.payment_method, text)'
  );

  IF v_legacy_fn IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.mark_remaining_payment_paid(uuid, public.payment_method, text) FROM PUBLIC, anon, authenticated';
  END IF;
END
$$;
