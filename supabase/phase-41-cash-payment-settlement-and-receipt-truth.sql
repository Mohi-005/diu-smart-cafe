/* ============================================================================
   PHASE 41: CASH PAYMENT SETTLEMENT AT COLLECTION & RECEIPT TRUTH
   ----------------------------------------------------------------------------
   Additive, idempotent hotfix migration.

   Fixes the false-PAID remaining CASH payment bug:
   - Previously, `submit_student_remaining_payment(order_id, 'cash', null)`
     immediately marked the remaining payment `paid`, populated `verified_at`,
     and set `orders.fully_paid_at` / `orders.bill_slip_ready_at` before the
     Shopkeeper physically received the cash.
   - Now:
     1. Student CASH submission records the remaining payment as `submitted`
        with `verified_at = NULL`, `confirmed_by = NULL`, and does NOT set
        `orders.fully_paid_at` or `orders.bill_slip_ready_at`.
     2. `confirm_remaining_payment_received(uuid)` rejects pending `cash`
        payments so cash can ONLY be confirmed at physical handover via
        `collect_order(uuid)`.
     3. `collect_order(uuid)` atomically verifies authorization, cafe ownership,
        `ready` status, exact outstanding balance, and pending `cash` row —
        then marks that exact `cash` row `paid` with `confirmed_by = auth.uid()`
        and `verified_at = now()`, sets `fully_paid_at` / `bill_slip_ready_at`,
        recalculates due to zero, and marks the order `collected` in ONE
        transaction.
     4. Submitted bKash/Nagad payments continue to block `collect_order(uuid)`
        until explicitly confirmed via `confirm_remaining_payment_received(uuid)`.

   Safety:
   - Does NOT modify Phase 38, Phase 39, or Phase 40 migration files.
   - Preserves exact function signatures, SECURITY DEFINER, safe search_path,
     cafe-ownership checks, row-level locking (`FOR UPDATE`), and grants.
   - STAGING FIRST. Do NOT apply to Production without explicit approval.
   ============================================================================ */

-- ----------------------------------------------------------------------------
-- 1. STUDENT REMAINING PAYMENT: CASH STAYS SUBMITTED (UNPAID) UNTIL COLLECTION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_student_remaining_payment(
  p_order_id uuid,
  p_payment_method text,
  p_transaction_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_method text;
  v_txid text;
  v_order public.orders%ROWTYPE;
  v_existing_payment public.payments%ROWTYPE;
  v_advance_paid numeric := 0;
  v_remaining_paid numeric := 0;
  v_remaining_amount numeric := 0;
  v_fee_percentage numeric := 0;
  v_fee numeric := 0;
  v_charged_amount numeric := 0;
  v_now timestamptz := now();
  v_payment_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be logged in.';
  END IF;

  v_method := lower(trim(COALESCE(p_payment_method, '')));
  v_txid := NULLIF(trim(COALESCE(p_transaction_id, '')), '');

  IF v_method NOT IN ('cash', 'bkash', 'nagad') THEN
    RAISE EXCEPTION 'Invalid remaining payment method.';
  END IF;

  IF v_method IN ('bkash', 'nagad') AND (v_txid IS NULL OR char_length(v_txid) < 4) THEN
    RAISE EXCEPTION 'A valid transaction ID is required for bKash or Nagad.';
  END IF;

  IF v_method = 'cash' AND v_txid IS NOT NULL THEN
    RAISE EXCEPTION 'Cash payment must not include a transaction ID.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND student_id = v_user_id
  FOR UPDATE;

  IF v_order.id IS NULL THEN
    RAISE EXCEPTION 'Order not found or you are not allowed to access this order.';
  END IF;

  IF v_order.status <> 'ready' THEN
    RAISE EXCEPTION 'Remaining payment can only be submitted when the order is ready.';
  END IF;

  SELECT COALESCE(SUM(p.amount), 0)
  INTO v_advance_paid
  FROM public.payments p
  WHERE p.order_id = p_order_id
    AND p.student_id = v_user_id
    AND p.payment_stage = 'advance'
    AND p.status = 'paid';

  SELECT COALESCE(SUM(p.amount), 0)
  INTO v_remaining_paid
  FROM public.payments p
  WHERE p.order_id = p_order_id
    AND p.student_id = v_user_id
    AND p.payment_stage = 'remaining'
    AND p.status = 'paid';

  v_remaining_amount := GREATEST(
    round(COALESCE(v_order.total_amount, 0) - v_advance_paid - v_remaining_paid, 2),
    0
  );

  IF v_remaining_amount <= 0.01 THEN
    RAISE EXCEPTION 'There is no remaining payment due for this order.';
  END IF;

  -- Lock existing remaining payment row
  SELECT *
  INTO v_existing_payment
  FROM public.payments
  WHERE order_id = p_order_id
    AND student_id = v_user_id
    AND payment_stage = 'remaining'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_existing_payment.id IS NOT NULL THEN
    IF v_existing_payment.status = 'paid' THEN
      RAISE EXCEPTION 'Remaining payment has already been completed.';
    END IF;

    IF v_existing_payment.status NOT IN ('unpaid', 'pending', 'failed') THEN
      RAISE EXCEPTION 'Remaining payment is already submitted and waiting for shopkeeper confirmation.';
    END IF;
  END IF;

  -- CASH: Student selection is NOT proof of payment.
  -- Record as `submitted` with verified_at = NULL, confirmed_by = NULL.
  -- Do NOT set orders.fully_paid_at or orders.bill_slip_ready_at.
  -- Only Shopkeeper MARK COLLECTED (`collect_order`) can settle this CASH row.
  IF v_method = 'cash' THEN
    IF v_existing_payment.id IS NOT NULL THEN
      UPDATE public.payments
      SET
        amount = v_remaining_amount,
        cashout_fee_amount = 0,
        charged_amount = v_remaining_amount,
        payment_method = 'cash'::public.payment_method,
        transaction_id = NULL,
        status = 'submitted',
        submitted_at = v_now,
        verified_at = NULL,
        confirmed_by = NULL,
        rejection_reason = NULL,
        updated_at = v_now
      WHERE id = v_existing_payment.id
      RETURNING id INTO v_payment_id;
    ELSE
      INSERT INTO public.payments (
        order_id,
        student_id,
        payment_stage,
        amount,
        cashout_fee_amount,
        charged_amount,
        status,
        payment_method,
        transaction_id,
        submitted_at,
        verified_at,
        confirmed_by
      )
      VALUES (
        p_order_id,
        v_user_id,
        'remaining',
        v_remaining_amount,
        0,
        v_remaining_amount,
        'submitted',
        'cash'::public.payment_method,
        NULL,
        v_now,
        NULL,
        NULL
      )
      RETURNING id INTO v_payment_id;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment_id,
      'payment_stage', 'remaining',
      'payment_status', 'submitted',
      'amount', v_remaining_amount,
      'cashout_fee_percentage', 0,
      'cashout_fee_amount', 0,
      'charged_amount', v_remaining_amount,
      'payment_method', 'cash',
      'total_paid', round(v_advance_paid + v_remaining_paid, 2),
      'remaining_due', v_remaining_amount,
      'fully_paid', false,
      'bill_slip_ready', false,
      'verification_mode', 'cash_awaiting_shopkeeper_collection'
    );
  END IF;

  -- bKash / Nagad: manual TrxID -> SUBMITTED ONLY until shopkeeper clicks CONFIRM PAYMENT RECEIVED.
  PERFORM pg_advisory_xact_lock(hashtext('txid:' || lower(v_txid)));

  IF EXISTS (
    SELECT 1
    FROM public.payments p
    WHERE lower(trim(COALESCE(p.transaction_id, ''))) = lower(v_txid)
      AND p.id <> COALESCE(v_existing_payment.id, '00000000-0000-0000-0000-000000000000'::uuid)
      AND p.status IN ('submitted', 'paid')
  ) THEN
    RAISE EXCEPTION 'This transaction ID has already been used.';
  END IF;

  IF v_method = 'bkash' THEN
    v_fee_percentage := public.get_bkash_cashout_fee_percentage();
    v_fee := round(v_remaining_amount * v_fee_percentage / 100, 2);
  ELSE
    v_fee_percentage := 0;
    v_fee := 0;
  END IF;
  v_charged_amount := round(v_remaining_amount + v_fee, 2);

  IF v_existing_payment.id IS NOT NULL THEN
    UPDATE public.payments
    SET
      amount = v_remaining_amount,
      cashout_fee_amount = v_fee,
      charged_amount = v_charged_amount,
      payment_method = v_method::public.payment_method,
      transaction_id = v_txid,
      status = 'submitted',
      submitted_at = v_now,
      verified_at = NULL,
      confirmed_by = NULL,
      rejection_reason = NULL,
      updated_at = v_now
    WHERE id = v_existing_payment.id
    RETURNING id INTO v_payment_id;
  ELSE
    INSERT INTO public.payments (
      order_id,
      student_id,
      payment_stage,
      amount,
      cashout_fee_amount,
      charged_amount,
      status,
      payment_method,
      transaction_id,
      submitted_at
    )
    VALUES (
      p_order_id,
      v_user_id,
      'remaining',
      v_remaining_amount,
      v_fee,
      v_charged_amount,
      'submitted',
      v_method::public.payment_method,
      v_txid,
      v_now
    )
    RETURNING id INTO v_payment_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', v_payment_id,
    'payment_stage', 'remaining',
    'payment_status', 'submitted',
    'amount', v_remaining_amount,
    'cashout_fee_percentage', v_fee_percentage,
    'cashout_fee_amount', v_fee,
    'charged_amount', v_charged_amount,
    'payment_method', v_method,
    'transaction_id', v_txid,
    'total_paid', round(v_advance_paid + v_remaining_paid, 2),
    'remaining_due', v_remaining_amount,
    'fully_paid', false,
    'bill_slip_ready', false,
    'verification_mode', 'manual_awaiting_shopkeeper_confirmation'
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 2. KEEP BKASH CONFIRMATION SEPARATE FROM PENDING CASH COLLECTION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_remaining_payment_received(
  p_order_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
  v_remaining public.payments%ROWTYPE;
  v_advance_paid numeric := 0;
  v_remaining_paid numeric := 0;
  v_total_paid numeric := 0;
  v_remaining_due numeric := 0;
  v_now timestamptz := now();
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = v_user_id;

  IF v_role IS NULL OR v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'You are not allowed to confirm remaining payment.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to confirm payment for another cafe.';
  END IF;

  IF v_order.status <> 'ready' THEN
    RAISE EXCEPTION 'Remaining payment can only be confirmed when the order is ready.';
  END IF;

  SELECT *
  INTO v_remaining
  FROM public.payments
  WHERE order_id = v_order.id
    AND payment_stage = 'remaining'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No remaining payment submission was found for this order.';
  END IF;

  -- Idempotent: if already paid, return current totals cleanly.
  IF v_remaining.status = 'paid' THEN
    SELECT COALESCE(SUM(p.amount), 0) INTO v_total_paid
    FROM public.payments p
    WHERE p.order_id = v_order.id AND p.status = 'paid';
    v_remaining_due := GREATEST(round(v_order.total_amount - v_total_paid, 2), 0);
    RETURN jsonb_build_object(
      'success', true,
      'already_paid', true,
      'order_id', v_order.id,
      'payment_id', v_remaining.id,
      'payment_status', 'paid',
      'total_paid', round(v_total_paid, 2),
      'remaining_due', v_remaining_due,
      'fully_paid', (v_remaining_due <= 0.01),
      'bill_slip_ready', (v_remaining_due <= 0.01)
    );
  END IF;

  IF v_remaining.status <> 'submitted' THEN
    RAISE EXCEPTION 'Remaining payment has not been submitted yet.';
  END IF;

  -- Cash remaining payments must be settled exclusively at physical handover via Mark Collected.
  IF v_remaining.payment_method = 'cash' THEN
    RAISE EXCEPTION 'Pending cash remaining payment must be confirmed via Mark Collected after physically receiving the cash.';
  END IF;

  UPDATE public.payments
  SET
    status = 'paid',
    verified_at = v_now,
    confirmed_by = v_user_id,
    rejection_reason = NULL,
    updated_at = v_now
  WHERE id = v_remaining.id;

  v_advance_paid := COALESCE((
    SELECT SUM(p.amount)
    FROM public.payments p
    WHERE p.order_id = v_order.id
      AND p.payment_stage = 'advance'
      AND p.status = 'paid'
  ), 0);

  v_remaining_paid := COALESCE((
    SELECT SUM(p.amount)
    FROM public.payments p
    WHERE p.order_id = v_order.id
      AND p.payment_stage = 'remaining'
      AND p.status = 'paid'
  ), 0);

  v_total_paid := round(v_advance_paid + v_remaining_paid, 2);
  v_remaining_due := GREATEST(round(v_order.total_amount - v_total_paid, 2), 0);

  IF v_remaining_due <= 0.01 THEN
    UPDATE public.orders
    SET
      fully_paid_at = COALESCE(fully_paid_at, v_now),
      bill_slip_ready_at = COALESCE(bill_slip_ready_at, v_now),
      updated_at = v_now
    WHERE id = v_order.id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'payment_id', v_remaining.id,
    'payment_status', 'paid',
    'payment_method', v_remaining.payment_method,
    'transaction_id', v_remaining.transaction_id,
    'total_paid', v_total_paid,
    'remaining_due', v_remaining_due,
    'fully_paid', (v_remaining_due <= 0.01),
    'bill_slip_ready', (v_remaining_due <= 0.01)
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 3. ATOMIC CASH SETTLEMENT INSIDE COLLECT_ORDER (MARK COLLECTED)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.collect_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
  v_remaining public.payments%ROWTYPE;
  v_has_remaining boolean := false;
  v_cash_settled boolean := false;
  v_advance_paid numeric := 0;
  v_remaining_paid numeric := 0;
  v_total_paid numeric := 0;
  v_remaining_due numeric := 0;
  v_now timestamptz := now();
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = v_user_id;

  IF v_role IS NULL OR v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'You are not allowed to collect this order.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to collect this order.';
  END IF;

  IF v_order.status = 'collected' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_collected', true,
      'order_id', v_order.id,
      'status', 'collected'
    );
  END IF;

  IF v_order.status <> 'ready' THEN
    RAISE EXCEPTION 'Only ready orders can be collected.';
  END IF;

  -- Block collection whenever any non-cash payment (or any advance payment) is still submitted.
  IF EXISTS (
    SELECT 1
    FROM public.payments p
    WHERE p.order_id = v_order.id
      AND p.status = 'submitted'
      AND NOT (
        p.payment_stage = 'remaining'
        AND p.payment_method = 'cash'
      )
  ) THEN
    RAISE EXCEPTION 'A submitted payment is still awaiting confirmation before collection.';
  END IF;

  v_advance_paid := COALESCE((
    SELECT SUM(p.amount)
    FROM public.payments p
    WHERE p.order_id = v_order.id
      AND p.payment_stage = 'advance'
      AND p.status = 'paid'
  ), 0);

  v_remaining_paid := COALESCE((
    SELECT SUM(p.amount)
    FROM public.payments p
    WHERE p.order_id = v_order.id
      AND p.payment_stage = 'remaining'
      AND p.status = 'paid'
  ), 0);

  IF v_advance_paid <= 0 THEN
    RAISE EXCEPTION 'Advance payment is not paid.';
  END IF;

  v_total_paid := round(v_advance_paid + v_remaining_paid, 2);
  v_remaining_due := GREATEST(round(v_order.total_amount - v_total_paid, 2), 0);

  -- Branch B: Atomically settle an eligible submitted remaining CASH payment.
  IF v_remaining_due > 0.01 THEN
    SELECT *
    INTO v_remaining
    FROM public.payments
    WHERE order_id = v_order.id
      AND payment_stage = 'remaining'
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    v_has_remaining := FOUND;

    IF NOT v_has_remaining
       OR v_remaining.status <> 'submitted'
       OR v_remaining.payment_method <> 'cash'
    THEN
      RAISE EXCEPTION 'Remaining payment has not been fully paid.';
    END IF;

    IF abs(round(COALESCE(v_remaining.amount, 0)::numeric, 2) - v_remaining_due) > 0.01 THEN
      RAISE EXCEPTION 'Pending cash payment amount does not match the remaining balance due.';
    END IF;

    UPDATE public.payments
    SET
      status = 'paid',
      verified_at = v_now,
      confirmed_by = v_user_id,
      rejection_reason = NULL,
      updated_at = v_now
    WHERE id = v_remaining.id;

    -- Recalculate strictly from committed database payment rows.
    v_advance_paid := COALESCE((
      SELECT SUM(p.amount)
      FROM public.payments p
      WHERE p.order_id = v_order.id
        AND p.payment_stage = 'advance'
        AND p.status = 'paid'
    ), 0);

    v_remaining_paid := COALESCE((
      SELECT SUM(p.amount)
      FROM public.payments p
      WHERE p.order_id = v_order.id
        AND p.payment_stage = 'remaining'
        AND p.status = 'paid'
    ), 0);

    v_total_paid := round(v_advance_paid + v_remaining_paid, 2);
    v_remaining_due := GREATEST(round(v_order.total_amount - v_total_paid, 2), 0);

    IF v_remaining_due > 0.01 THEN
      RAISE EXCEPTION 'Order balance could not be settled completely.';
    END IF;

    v_cash_settled := true;
  END IF;

  UPDATE public.orders
  SET
    status = 'collected',
    collected_at = COALESCE(collected_at, v_now),
    fully_paid_at = COALESCE(fully_paid_at, v_now),
    bill_slip_ready_at = COALESCE(bill_slip_ready_at, v_now),
    updated_at = v_now
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', 'collected',
    'cash_settled', v_cash_settled,
    'remaining_payment_id', CASE WHEN v_cash_settled THEN v_remaining.id ELSE NULL END,
    'remaining_payment_status', CASE WHEN v_cash_settled THEN 'paid' ELSE NULL END,
    'confirmed_by', CASE WHEN v_cash_settled THEN v_user_id ELSE NULL END,
    'total_paid', v_total_paid,
    'remaining_due', 0,
    'fully_paid', true,
    'bill_slip_ready', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_student_remaining_payment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_remaining_payment(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_remaining_payment_received(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_remaining_payment_received(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.collect_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collect_order(uuid) TO authenticated;
