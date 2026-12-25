/* ============================================================================
   PHASE 38: ORDER LIFECYCLE, PAYMENT LIFECYCLE, CANCELLATION & REFUND LOGIC
   ----------------------------------------------------------------------------
   Additive migration implementing the approved Student & Shopkeeper flow:
   1. Pre-order 50% advance (cafe advance_payment_percent):
      - bKash/Nagad TrxID stays SUBMITTED (never auto-paid / never auto-confirmed).
      - 5-minute student cancellation window starts from server-side submission.
      - Expiry of 5 minutes NEVER auto-confirms or starts prep.
      - Student cancellation during window:
          * Paid advance      -> refund_pending (idempotent, no duplicates).
          * Submitted advance -> failed + refund_status = 'review_required'
                                 (preserved as unverified cancelled claim).
      - Shopkeeper START PREPARING atomically confirms submitted advance PAID,
        moves order to PREPARING, closes cancellation window, idempotent.
      - Shopkeeper CANCEL ORDER on pending Pre-order rejects TrxID safely with
        cancellation_reason (e.g. 'Wrong Transaction ID') without marking PAID.
   2. Pre-order remaining 50% payment (begins when marked READY):
      - Marking READY exposes remaining payment request on the order.
      - Student CASH remaining -> immediately PAID (physical handoff done),
        recalculates totals, marks fully_paid_at & bill_slip_ready_at.
      - Student bKash/Nagad remaining -> SUBMITTED until shopkeeper clicks
        CONFIRM PAYMENT RECEIVED; wrong TrxID can be rejected safely without
        changing remaining balance owed or collecting the order.
   3. Instant Buy CASH -> immediately PAID & CONFIRMED, bill_slip_ready_at set.
   4. Counter POS CASH -> always PAID & CONFIRMED, idempotent, bill_slip_ready_at.
   5. Collection security -> rejects if any payment is submitted or due > 0.
   6. Refund security -> enforces cafe ownership in process_refund_advance_payment,
      unique index on refund_history(payment_id), review claim RPCs.

   IMPORTANT:
   - STAGING ONLY during Master Prompt 1. NEVER apply to Production without approval.
   - Does NOT edit any previous migration (phase-32 through phase-37).
   - Does NOT drop tables, delete historical payment records, or reset data.
   ============================================================================ */

-- ----------------------------------------------------------------------------
-- 1. ADDITIVE COLUMNS & INDEXES
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancellation_reason text,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS remaining_payment_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS fully_paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS bill_slip_ready_at timestamptz;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rejection_reason text;

CREATE INDEX IF NOT EXISTS idx_payments_refund_review
  ON public.payments (refund_status, submitted_at DESC)
  WHERE refund_status IN ('refund_pending', 'review_required');

CREATE INDEX IF NOT EXISTS idx_orders_bill_slip_ready
  ON public.orders (cafe_id, bill_slip_ready_at DESC)
  WHERE bill_slip_ready_at IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS refund_history_payment_id_unique_idx
  ON public.refund_history (payment_id);

-- ----------------------------------------------------------------------------
-- 2. TRIGGER: START 5-MIN CANCELLATION WINDOW ON PRE-ORDER ADVANCE SUBMISSION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_advance_payment_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_submitted_at timestamptz;
  v_total numeric;
  v_order_source text;
  v_order_type text;
BEGIN
  IF NEW.payment_stage = 'advance'
     AND NEW.status = 'submitted'
     AND (
       TG_OP = 'INSERT'
       OR (
         TG_OP = 'UPDATE'
         AND OLD.status IS DISTINCT FROM 'submitted'
       )
     )
  THEN
    SELECT o.total_amount, o.order_source, o.order_type
    INTO v_total, v_order_source, v_order_type
    FROM public.orders o
    WHERE o.id = NEW.order_id;

    -- Walk-in counter orders have no student self-service cancellation/refund secret.
    IF NEW.student_id IS NULL OR v_order_source = 'shopkeeper_counter' THEN
      RETURN NEW;
    END IF;

    -- Instant Buy (full payment) has no 5-minute cancellation window.
    IF v_order_type = 'instant'
       OR (v_total IS NOT NULL AND NEW.amount >= v_total - 0.01)
    THEN
      UPDATE public.orders
      SET cancellation_deadline_at = NULL
      WHERE id = NEW.order_id
        AND student_id = NEW.student_id;

      RETURN NEW;
    END IF;

    v_submitted_at := COALESCE(NEW.submitted_at, now());

    IF NEW.submitted_at IS NULL THEN
      UPDATE public.payments
      SET
        submitted_at = v_submitted_at,
        updated_at = now()
      WHERE id = NEW.id;
    END IF;

    INSERT INTO public.payment_refund_secrets (
      payment_id,
      student_id,
      secret_code
    )
    VALUES (
      NEW.id,
      NEW.student_id,
      public.generate_refund_secret_code()
    )
    ON CONFLICT (payment_id) DO NOTHING;

    -- Begin the 5-minute student cancellation window strictly from server submission time.
    -- Expiry NEVER auto-confirms the order; it only closes student cancellation permission.
    UPDATE public.orders
    SET
      cancellation_deadline_at = COALESCE(
        cancellation_deadline_at,
        v_submitted_at + interval '5 minutes'
      ),
      updated_at = now()
    WHERE id = NEW.order_id
      AND student_id = NEW.student_id
      AND status = 'payment_pending';
  END IF;

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 3. SUBMIT MANUAL PAYMENT (PRE-ORDER ADVANCE + INSTANT BUY CASH/BKASH)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_manual_payment(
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
  v_is_frozen boolean;
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_method text;
  v_txid text;
  v_is_instant boolean;
  v_expected_amount numeric(10,2);
  v_fee_percentage numeric;
  v_cashout_fee numeric(10,2);
  v_charged_amount numeric(10,2);
  v_advance_percent numeric;
  v_now timestamptz := now();
  v_deadline timestamptz := NULL;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT p.is_frozen
  INTO v_is_frozen
  FROM public.profiles p
  WHERE p.id = v_user_id;

  IF COALESCE(v_is_frozen, false) THEN
    RAISE EXCEPTION 'Your account is frozen and cannot submit payments.';
  END IF;

  v_method := lower(trim(COALESCE(p_payment_method, '')));
  v_txid := NULLIF(trim(COALESCE(p_transaction_id, '')), '');

  IF v_method NOT IN ('bkash', 'nagad', 'cash') THEN
    RAISE EXCEPTION 'Supported payment methods are bKash, Nagad, or Cash (Instant Buy only).';
  END IF;

  -- Lock order and enforce ownership + valid status transition
  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND student_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or does not belong to this account.';
  END IF;

  IF v_order.status <> 'payment_pending' THEN
    RAISE EXCEPTION 'This order is not waiting for advance payment submission.';
  END IF;

  -- Lock advance payment record
  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE order_id = p_order_id
    AND student_id = v_user_id
    AND payment_stage = 'advance'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record was not found.';
  END IF;

  IF v_payment.status NOT IN ('unpaid', 'failed') THEN
    RAISE EXCEPTION 'This payment is already submitted or processed.';
  END IF;

  -- Determine Instant Buy vs Pre-order strictly from server-side records
  v_is_instant := COALESCE(v_order.order_type = 'instant', false)
    OR round(COALESCE(v_payment.amount, 0)::numeric, 2)
       >= round(COALESCE(v_order.total_amount, 0)::numeric, 2) - 0.01;

  -- Verify expected amount strictly server-side using cafe advance_payment_percent
  SELECT COALESCE(advance_payment_percent, 50)
  INTO v_advance_percent
  FROM public.cafes
  WHERE id = v_order.cafe_id;

  v_expected_amount := CASE
    WHEN v_is_instant THEN round(v_order.total_amount::numeric, 2)
    ELSE round((v_order.total_amount * COALESCE(v_advance_percent, 50) / 100)::numeric, 2)
  END;

  IF abs(round(COALESCE(v_payment.amount, 0)::numeric, 2) - v_expected_amount) > 0.01 THEN
    RAISE EXCEPTION 'Payment amount does not match the server-calculated required amount.';
  END IF;

  -- bKash / Nagad: manual TrxID submission -> SUBMITTED ONLY (never auto-paid/confirmed)
  IF v_method IN ('bkash', 'nagad') THEN
    IF v_txid IS NULL OR char_length(v_txid) < 4 THEN
      RAISE EXCEPTION 'A valid transaction ID (at least 4 characters) is required.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('txid:' || lower(v_txid)));

    IF EXISTS (
      SELECT 1
      FROM public.payments p
      WHERE lower(trim(COALESCE(p.transaction_id, ''))) = lower(v_txid)
        AND p.id <> v_payment.id
        AND p.status IN ('submitted', 'paid')
    ) THEN
      RAISE EXCEPTION 'This transaction ID has already been used.';
    END IF;

    IF v_method = 'bkash' THEN
      v_fee_percentage := public.get_bkash_cashout_fee_percentage();
      v_cashout_fee := round(v_expected_amount * v_fee_percentage / 100, 2);
    ELSE
      v_fee_percentage := 0;
      v_cashout_fee := 0;
    END IF;

    v_charged_amount := round(v_expected_amount + v_cashout_fee, 2);
    v_deadline := CASE WHEN v_is_instant THEN NULL ELSE v_now + interval '5 minutes' END;

    -- Set order deadline first so trigger sees the authoritative server timestamp.
    UPDATE public.orders
    SET
      status = 'payment_pending',
      order_type = CASE WHEN v_is_instant THEN 'instant' ELSE 'preorder' END,
      cancellation_deadline_at = v_deadline,
      updated_at = v_now
    WHERE id = p_order_id;

    UPDATE public.payments
    SET
      payment_method = v_method::public.payment_method,
      transaction_id = v_txid,
      submitted_at = v_now,
      verified_at = NULL,
      confirmed_by = NULL,
      rejection_reason = NULL,
      status = 'submitted',
      cashout_fee_amount = v_cashout_fee,
      charged_amount = v_charged_amount,
      updated_at = v_now
    WHERE id = v_payment.id;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment.id,
      'payment_status', 'submitted',
      'order_status', 'payment_pending',
      'order_type', CASE WHEN v_is_instant THEN 'instant_buy' ELSE 'pre_order' END,
      'payment_method', v_method,
      'transaction_id', v_txid,
      'amount', v_expected_amount,
      'cashout_fee_percentage', v_fee_percentage,
      'cashout_fee_amount', v_cashout_fee,
      'charged_amount', v_charged_amount,
      'submitted_at', v_now,
      'cancellation_deadline_at', v_deadline,
      'total_paid', 0,
      'remaining_due', round(v_order.total_amount::numeric, 2),
      'verification_mode', 'manual_awaiting_shopkeeper_confirmation'
    );
  END IF;

  -- Instant Buy CASH: Student already handed cash to shopkeeper -> PAID & CONFIRMED immediately.
  IF v_method = 'cash' THEN
    IF NOT v_is_instant THEN
      RAISE EXCEPTION 'Cash payment is available only for Instant Buy.';
    END IF;

    IF v_txid IS NOT NULL THEN
      RAISE EXCEPTION 'Cash payment must not include a transaction ID.';
    END IF;

    UPDATE public.payments
    SET
      payment_method = 'cash'::public.payment_method,
      transaction_id = NULL,
      submitted_at = v_now,
      verified_at = v_now,
      confirmed_by = NULL,
      rejection_reason = NULL,
      status = 'paid',
      cashout_fee_amount = 0,
      charged_amount = v_expected_amount,
      updated_at = v_now
    WHERE id = v_payment.id;

    UPDATE public.orders
    SET
      status = 'confirmed',
      order_type = 'instant',
      cancellation_deadline_at = NULL,
      fully_paid_at = v_now,
      bill_slip_ready_at = v_now,
      updated_at = v_now
    WHERE id = p_order_id;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment.id,
      'payment_status', 'paid',
      'order_status', 'confirmed',
      'order_type', 'instant_buy',
      'payment_method', 'cash',
      'amount', v_expected_amount,
      'cashout_fee_percentage', 0,
      'cashout_fee_amount', 0,
      'charged_amount', v_expected_amount,
      'submitted_at', v_now,
      'verified_at', v_now,
      'cancellation_deadline_at', NULL,
      'total_paid', v_expected_amount,
      'remaining_due', 0,
      'fully_paid', true,
      'bill_slip_ready', true,
      'verification_mode', 'instant_cash_paid'
    );
  END IF;

  RAISE EXCEPTION 'Unsupported payment method.';
END;
$function$;

-- ----------------------------------------------------------------------------
-- 4. STUDENT CANCELLATION (5-MIN WINDOW + SAFE UNVERIFIED CLAIM PRESERVATION)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_student_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND student_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_order.status = 'cancelled' THEN
    -- Idempotent: return cancelled safely without creating duplicate refunds.
    RETURN jsonb_build_object(
      'success', false,
      'already_cancelled', true,
      'message', 'This order is already cancelled.'
    );
  END IF;

  IF v_order.status = 'collected' THEN
    RAISE EXCEPTION 'Collected orders cannot be cancelled.';
  END IF;

  IF v_order.status IN ('preparing', 'ready') THEN
    RAISE EXCEPTION 'This order is already being prepared and can no longer be cancelled.';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE order_id = v_order.id
    AND payment_stage = 'advance'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  -- Enforce 5-minute server-side cancellation window.
  -- Expiry NEVER confirms the order or verifies a submitted Transaction ID.
  IF v_order.cancellation_deadline_at IS NOT NULL
     AND v_now > v_order.cancellation_deadline_at THEN
    IF FOUND AND v_payment.status = 'paid' THEN
      UPDATE public.payments
      SET
        status = 'non_refundable',
        refund_status = 'non_refundable',
        updated_at = v_now
      WHERE id = v_payment.id;
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'CANCELLATION_WINDOW_EXPIRED',
      'order_status', v_order.status,
      'message', 'Cancellation window expired. This order can no longer be cancelled.'
    );
  END IF;

  -- Cancel order and immediately release any reserved kitchen slot.
  UPDATE public.orders
  SET
    status = 'cancelled',
    cancelled_at = v_now,
    cancelled_by = v_user_id,
    cancellation_reason = 'Cancelled by student',
    cancellation_deadline_at = NULL,
    scheduled_start_at = NULL,
    estimated_ready_at = NULL,
    updated_at = v_now
  WHERE id = v_order.id;

  IF FOUND THEN
    IF v_payment.status = 'paid' THEN
      -- Confirmed advance payment -> enters Refund Management queue safely.
      UPDATE public.payments
      SET
        status = 'refund_pending',
        refund_status = COALESCE(NULLIF(refund_status, ''), 'refund_pending'),
        refund_requested_at = COALESCE(refund_requested_at, v_now),
        refund_note = COALESCE(refund_note, 'Student cancelled within allowed cancellation window after payment confirmation.'),
        updated_at = v_now
      WHERE id = v_payment.id;

      INSERT INTO public.payment_refund_secrets (payment_id, student_id, secret_code)
      VALUES (v_payment.id, v_user_id, public.generate_refund_secret_code())
      ON CONFLICT (payment_id) DO NOTHING;

      RETURN jsonb_build_object(
        'success', true,
        'order_id', v_order.id,
        'status', 'cancelled',
        'payment_status', 'refund_pending',
        'refund_status', 'refund_pending',
        'message', 'Order cancelled successfully. Your confirmed advance payment is pending refund.'
      );
    ELSIF v_payment.status = 'submitted' THEN
      -- Unverified TrxID claim -> preserve for Refund Management review without marking PAID!
      UPDATE public.payments
      SET
        status = 'failed',
        refund_status = 'review_required',
        refund_requested_at = COALESCE(refund_requested_at, v_now),
        refund_note = 'Student cancelled within 5-minute window before advance payment confirmation. Verify whether payment arrived before refunding.',
        updated_at = v_now
      WHERE id = v_payment.id;

      RETURN jsonb_build_object(
        'success', true,
        'order_id', v_order.id,
        'status', 'cancelled',
        'payment_status', 'failed',
        'refund_status', 'review_required',
        'message', 'Order cancelled successfully. Your submitted transaction ID has been saved for refund review.'
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', 'cancelled',
    'message', 'Order cancelled successfully.'
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 5. START PREPARING (ATOMIC ADVANCE PAYMENT CONFIRMATION + PREP START)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prepare_instant_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_is_instant boolean := false;
  v_advance_paid numeric := 0;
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

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'User profile was not found.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  -- SHOPKEEPER / ADMIN: "START PREPARING"
  IF v_role IN ('shopkeeper', 'admin') THEN
    IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
      RAISE EXCEPTION 'You are not allowed to prepare this order.';
    END IF;

    IF v_order.status = 'cancelled' THEN
      RAISE EXCEPTION 'Cancelled orders cannot enter preparation.';
    END IF;

    IF v_order.status = 'collected' THEN
      RAISE EXCEPTION 'Collected orders cannot enter preparation.';
    END IF;

    IF v_order.status = 'ready' THEN
      RAISE EXCEPTION 'This order is already ready for pickup.';
    END IF;

    SELECT *
    INTO v_payment
    FROM public.payments
    WHERE order_id = v_order.id
      AND payment_stage = 'advance'
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    -- Idempotent: if already preparing with paid advance, do not double-process.
    IF v_order.status = 'preparing' THEN
      IF NOT FOUND OR v_payment.status <> 'paid' THEN
        RAISE EXCEPTION 'Order is preparing but advance payment is not marked paid.';
      END IF;
      v_advance_paid := COALESCE(v_payment.amount, 0);
      v_remaining_due := GREATEST(v_order.total_amount - v_advance_paid, 0);
      RETURN jsonb_build_object(
        'success', true,
        'already_preparing', true,
        'order_id', v_order.id,
        'status', 'preparing',
        'advance_payment_status', 'paid',
        'total_paid', round(v_advance_paid, 2),
        'remaining_due', round(v_remaining_due, 2)
      );
    END IF;

    IF v_order.status = 'payment_pending' THEN
      IF NOT FOUND OR v_payment.status <> 'submitted' THEN
        RAISE EXCEPTION 'No submitted advance payment is waiting for confirmation.';
      END IF;

      -- Atomically confirm manual advance receipt as PAID
      UPDATE public.payments
      SET
        status = 'paid',
        verified_at = COALESCE(verified_at, v_now),
        confirmed_by = COALESCE(confirmed_by, v_user_id),
        rejection_reason = NULL,
        updated_at = v_now
      WHERE id = v_payment.id;

      v_payment.status := 'paid';
    ELSIF v_order.status = 'confirmed' THEN
      IF NOT FOUND OR v_payment.status <> 'paid' THEN
        RAISE EXCEPTION 'The advance payment is not paid yet.';
      END IF;
    ELSE
      RAISE EXCEPTION 'This order cannot be moved to preparing.';
    END IF;

    v_is_instant := COALESCE(v_order.order_type = 'instant', false)
      OR v_payment.amount >= v_order.total_amount - 0.01;
    v_advance_paid := COALESCE((
      SELECT SUM(p.amount)
      FROM public.payments p
      WHERE p.order_id = v_order.id
        AND p.status = 'paid'
    ), 0);
    v_remaining_due := GREATEST(v_order.total_amount - v_advance_paid, 0);

    -- Atomically move to PREPARING and close the student cancellation window.
    UPDATE public.orders
    SET
      status = 'preparing',
      prep_started_at = COALESCE(prep_started_at, v_now),
      cancellation_deadline_at = NULL,
      fully_paid_at = CASE WHEN v_remaining_due <= 0.01 THEN COALESCE(fully_paid_at, v_now) ELSE fully_paid_at END,
      bill_slip_ready_at = CASE WHEN v_remaining_due <= 0.01 THEN COALESCE(bill_slip_ready_at, v_now) ELSE bill_slip_ready_at END,
      updated_at = v_now
    WHERE id = v_order.id;

    RETURN jsonb_build_object(
      'success', true,
      'order_id', v_order.id,
      'order_type', CASE WHEN v_is_instant THEN 'instant_buy' ELSE 'preorder' END,
      'status', 'preparing',
      'advance_payment_id', v_payment.id,
      'advance_payment_status', 'paid',
      'cancellation_window_closed', true,
      'total_paid', round(v_advance_paid, 2),
      'remaining_due', round(v_remaining_due, 2),
      'fully_paid', (v_remaining_due <= 0.01)
    );
  END IF;

  -- STUDENT: existing Instant Buy checkout setup switch
  IF v_role = 'student' THEN
    IF v_order.student_id <> v_user_id THEN
      RAISE EXCEPTION 'Order not found or does not belong to this account.';
    END IF;

    IF v_order.status <> 'payment_pending' THEN
      RAISE EXCEPTION 'This order is not available for Instant Buy setup.';
    END IF;

    SELECT *
    INTO v_payment
    FROM public.payments
    WHERE order_id = p_order_id
      AND student_id = v_user_id
      AND payment_stage = 'advance'
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Advance payment record was not found.';
    END IF;

    IF v_payment.status NOT IN ('unpaid', 'failed') THEN
      RAISE EXCEPTION 'Payment has already been submitted and cannot be switched.';
    END IF;

    UPDATE public.payments
    SET
      amount = round(v_order.total_amount, 2),
      cashout_fee_amount = 0,
      charged_amount = round(v_order.total_amount, 2),
      status = 'unpaid',
      payment_method = NULL,
      transaction_id = NULL,
      submitted_at = NULL,
      verified_at = NULL,
      updated_at = v_now
    WHERE id = v_payment.id;

    UPDATE public.orders
    SET
      order_type = 'instant',
      pickup_mode = 'flexible',
      pickup_at = NULL,
      payment_required_amount = round(v_order.total_amount, 2),
      cancellation_deadline_at = NULL,
      updated_at = v_now
    WHERE id = p_order_id;

    RETURN jsonb_build_object(
      'success', true,
      'order_id', p_order_id,
      'order_type', 'instant_buy',
      'amount', round(v_order.total_amount, 2),
      'cashout_fee_amount', 0,
      'charged_amount', round(v_order.total_amount, 2),
      'cancellation_deadline_at', NULL
    );
  END IF;

  RAISE EXCEPTION 'You are not allowed to prepare this order.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.start_preparing_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
  SELECT public.prepare_instant_order(p_order_id);
$function$;

-- ----------------------------------------------------------------------------
-- 6. SHOPKEEPER CANCEL PENDING PRE-ORDER (E.G. WRONG TRANSACTION ID)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_pending_order_by_shopkeeper(
  p_order_id uuid,
  p_reason text DEFAULT 'Wrong Transaction ID'::text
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
  v_payment public.payments%ROWTYPE;
  v_reason text;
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
    RAISE EXCEPTION 'Only authorized shopkeepers or admins can cancel pending orders.';
  END IF;

  v_reason := COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Wrong Transaction ID');

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to cancel orders for another cafe.';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_cancelled', true,
      'order_id', v_order.id,
      'status', 'cancelled',
      'cancellation_reason', COALESCE(v_order.cancellation_reason, v_reason),
      'notification_message', 'Your order has been cancelled. Reason: ' || COALESCE(v_order.cancellation_reason, v_reason)
    );
  END IF;

  IF v_order.status <> 'payment_pending' THEN
    RAISE EXCEPTION 'Only pending orders awaiting payment confirmation can be cancelled with this action.';
  END IF;

  UPDATE public.orders
  SET
    status = 'cancelled',
    cancelled_at = v_now,
    cancelled_by = v_user_id,
    cancellation_reason = v_reason,
    cancellation_deadline_at = NULL,
    scheduled_start_at = NULL,
    estimated_ready_at = NULL,
    updated_at = v_now
  WHERE id = v_order.id;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE order_id = v_order.id
    AND payment_stage = 'advance'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND AND v_payment.status IN ('submitted', 'unpaid', 'pending') THEN
    UPDATE public.payments
    SET
      status = 'failed',
      refund_status = 'rejected',
      rejection_reason = v_reason,
      refund_note = v_reason,
      updated_at = v_now
    WHERE id = v_payment.id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', 'cancelled',
    'payment_status', CASE WHEN FOUND THEN 'failed' ELSE NULL END,
    'cancellation_reason', v_reason,
    'notification_message', 'Your order has been cancelled. Reason: ' || v_reason
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.reject_advance_payment(
  p_payment_id uuid,
  p_reason text DEFAULT 'Wrong Transaction ID'::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_order_id uuid;
BEGIN
  SELECT order_id INTO v_order_id
  FROM public.payments
  WHERE id = p_payment_id
    AND payment_stage = 'advance';

  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'Advance payment not found.';
  END IF;

  RETURN public.cancel_pending_order_by_shopkeeper(v_order_id, p_reason);
END;
$function$;

-- ----------------------------------------------------------------------------
-- 7. MARK READY: EXPOSE REMAINING 50% PAYMENT REQUEST AUTOMATICALLY
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_shopkeeper_order_status(
  p_order_id uuid,
  p_new_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
  v_advance_paid numeric := 0;
  v_remaining_paid numeric := 0;
  v_remaining_due numeric := 0;
  v_existing_rem public.payments%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_role IS NULL OR v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'You are not allowed to update order status.';
  END IF;

  IF p_new_status = 'preparing' THEN
    RETURN public.prepare_instant_order(p_order_id);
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
    RAISE EXCEPTION 'You are not allowed to update this order.';
  END IF;

  IF p_new_status = 'ready' THEN
    IF v_order.status <> 'preparing' THEN
      RAISE EXCEPTION 'Only preparing orders can be moved to ready.';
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

    v_remaining_due := GREATEST(round(v_order.total_amount - v_advance_paid - v_remaining_paid, 2), 0);

    UPDATE public.orders
    SET
      status = 'ready'::public.order_status,
      ready_at = COALESCE(ready_at, v_now),
      remaining_payment_requested_at = CASE
        WHEN v_remaining_due > 0.01 THEN COALESCE(remaining_payment_requested_at, v_now)
        ELSE remaining_payment_requested_at
      END,
      fully_paid_at = CASE
        WHEN v_remaining_due <= 0.01 THEN COALESCE(fully_paid_at, v_now)
        ELSE fully_paid_at
      END,
      bill_slip_ready_at = CASE
        WHEN v_remaining_due <= 0.01 THEN COALESCE(bill_slip_ready_at, v_now)
        ELSE bill_slip_ready_at
      END,
      updated_at = v_now
    WHERE id = v_order.id;

    -- Ensure an unpaid remaining-payment request row exists when a balance is owed.
    IF v_remaining_due > 0.01 THEN
      SELECT *
      INTO v_existing_rem
      FROM public.payments
      WHERE order_id = v_order.id
        AND payment_stage = 'remaining'
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE;

      IF NOT FOUND THEN
        INSERT INTO public.payments (
          order_id,
          student_id,
          payment_stage,
          amount,
          cashout_fee_amount,
          charged_amount,
          status
        )
        VALUES (
          v_order.id,
          v_order.student_id,
          'remaining',
          v_remaining_due,
          0,
          v_remaining_due,
          'unpaid'
        );
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'order_id', v_order.id,
      'status', 'ready',
      'remaining_due', v_remaining_due,
      'remaining_payment_requested', (v_remaining_due > 0.01),
      'fully_paid', (v_remaining_due <= 0.01)
    );
  END IF;

  RAISE EXCEPTION 'Invalid status transition.';
END;
$function$;

-- ----------------------------------------------------------------------------
-- 8. STUDENT REMAINING 50% PAYMENT (CASH = IMMEDIATE PAID, BKASH = SUBMITTED)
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

  -- Check existing remaining payment row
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

  -- CASH: physical handoff occurs before Student confirms -> PAID immediately, triggers Bill Slip.
  IF v_method = 'cash' THEN
    IF v_existing_payment.id IS NOT NULL THEN
      UPDATE public.payments
      SET
        amount = v_remaining_amount,
        cashout_fee_amount = 0,
        charged_amount = v_remaining_amount,
        payment_method = 'cash'::public.payment_method,
        transaction_id = NULL,
        status = 'paid',
        submitted_at = v_now,
        verified_at = v_now,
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
        verified_at
      )
      VALUES (
        p_order_id,
        v_user_id,
        'remaining',
        v_remaining_amount,
        0,
        v_remaining_amount,
        'paid',
        'cash'::public.payment_method,
        NULL,
        v_now,
        v_now
      )
      RETURNING id INTO v_payment_id;
    END IF;

    UPDATE public.orders
    SET
      fully_paid_at = COALESCE(fully_paid_at, v_now),
      bill_slip_ready_at = COALESCE(bill_slip_ready_at, v_now),
      updated_at = v_now
    WHERE id = p_order_id;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment_id,
      'payment_stage', 'remaining',
      'payment_status', 'paid',
      'amount', v_remaining_amount,
      'cashout_fee_percentage', 0,
      'cashout_fee_amount', 0,
      'charged_amount', v_remaining_amount,
      'payment_method', 'cash',
      'total_paid', round(v_advance_paid + v_remaining_paid + v_remaining_amount, 2),
      'remaining_due', 0,
      'fully_paid', true,
      'bill_slip_ready', true,
      'verification_mode', 'student_cash_handoff_paid'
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
-- 9. CONFIRM / REJECT REMAINING BKASH PAYMENT (ORDER-SPECIFIC SHOPKEEPER RPCS)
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

CREATE OR REPLACE FUNCTION public.reject_remaining_payment(
  p_order_id uuid,
  p_reason text DEFAULT 'Wrong Transaction ID'::text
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
  v_reason text;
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
    RAISE EXCEPTION 'You are not allowed to reject remaining payment.';
  END IF;

  v_reason := COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Wrong Transaction ID');

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to reject payment for another cafe.';
  END IF;

  IF v_order.status <> 'ready' THEN
    RAISE EXCEPTION 'Remaining payment can only be rejected while the order is ready.';
  END IF;

  SELECT *
  INTO v_remaining
  FROM public.payments
  WHERE order_id = v_order.id
    AND payment_stage = 'remaining'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND OR v_remaining.status <> 'submitted' THEN
    RAISE EXCEPTION 'No submitted remaining payment is awaiting confirmation.';
  END IF;

  UPDATE public.payments
  SET
    status = 'failed',
    rejection_reason = v_reason,
    refund_note = v_reason,
    updated_at = v_now
  WHERE id = v_remaining.id;

  SELECT COALESCE(SUM(p.amount), 0) INTO v_total_paid
  FROM public.payments p
  WHERE p.order_id = v_order.id AND p.status = 'paid';
  v_remaining_due := GREATEST(round(v_order.total_amount - v_total_paid, 2), 0);

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'payment_id', v_remaining.id,
    'payment_status', 'failed',
    'rejection_reason', v_reason,
    'total_paid', round(v_total_paid, 2),
    'remaining_due', v_remaining_due,
    'order_status', v_order.status
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 10. HARDEN COLLECT_ORDER (IDEMPOTENT, ZERO DUE, NO SUBMITTED PAYMENTS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.collect_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
  v_advance_paid numeric := 0;
  v_remaining_paid numeric := 0;
  v_total_paid numeric := 0;
  v_remaining_due numeric := 0;
BEGIN
  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = auth.uid();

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

  IF EXISTS (
    SELECT 1
    FROM public.payments p
    WHERE p.order_id = v_order.id
      AND p.status = 'submitted'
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

  v_total_paid := round(v_advance_paid + v_remaining_paid, 2);
  v_remaining_due := GREATEST(round(v_order.total_amount - v_total_paid, 2), 0);

  IF v_advance_paid <= 0 THEN
    RAISE EXCEPTION 'Advance payment is not paid.';
  END IF;

  IF v_remaining_due > 0.01 THEN
    RAISE EXCEPTION 'Remaining payment has not been fully paid.';
  END IF;

  UPDATE public.orders
  SET
    status = 'collected',
    collected_at = COALESCE(collected_at, now()),
    fully_paid_at = COALESCE(fully_paid_at, now()),
    updated_at = now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', 'collected',
    'total_paid', v_total_paid,
    'remaining_due', 0
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 11. HARDEN COUNTER POS ORDER (CASH ALWAYS PAID + CONFIRMED + BILL SLIP READY)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_shopkeeper_counter_order(
  p_cafe_id uuid,
  p_items jsonb,
  p_payment_method text DEFAULT 'cash'::text,
  p_payment_status text DEFAULT 'paid'::text,
  p_customer_name text DEFAULT NULL::text,
  p_customer_phone text DEFAULT NULL::text,
  p_pickup_at timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_idempotency_key text DEFAULT NULL::text,
  p_transaction_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_role public.user_role;
  v_method text;
  v_pay_status text;
  v_txid text;
  v_order_type text;
  v_pickup_mode text;
  v_idem_key text;
  v_clean_name text;
  v_clean_phone text;

  v_existing public.orders%ROWTYPE;
  v_order_id uuid;
  v_token_code text;
  v_display_token text;
  v_prefix text;
  v_issue_date date;
  v_sequence integer;
  v_payment_id uuid;

  v_prep_minutes integer;
  v_slot record;

  v_total numeric(10,2) := 0;
  v_item_id uuid;
  v_quantity integer;
  v_item_name text;
  v_item_price numeric(10,2);
  v_discount_percentage numeric(5,2);
  v_discounted_price numeric(10,2);
  v_item_cafe_id uuid;
  v_item_available boolean;
  v_item_active boolean;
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
    RAISE EXCEPTION 'Only authorized shopkeepers or admins can create counter orders.';
  END IF;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(p_cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to create orders for another cafe.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.cafes
    WHERE id = p_cafe_id AND is_active = true
  ) THEN
    RAISE EXCEPTION 'Selected cafe is not active.';
  END IF;

  v_method := lower(trim(COALESCE(p_payment_method, 'cash')));
  IF v_method NOT IN ('cash', 'bkash', 'nagad') THEN
    RAISE EXCEPTION 'Counter order payment method must be cash, bkash, or nagad.';
  END IF;

  -- Cash Counter POS is ALWAYS immediately PAID & CONFIRMED.
  IF v_method = 'cash' THEN
    v_pay_status := 'paid';
  ELSE
    v_pay_status := lower(trim(COALESCE(p_payment_status, 'paid')));
    IF v_pay_status NOT IN ('paid', 'pending', 'submitted') THEN
      RAISE EXCEPTION 'Counter order payment status must be paid, pending, or submitted.';
    END IF;
  END IF;

  v_txid := NULLIF(trim(COALESCE(p_transaction_id, '')), '');

  IF v_method IN ('bkash', 'nagad') THEN
    IF v_txid IS NULL OR char_length(v_txid) < 4 THEN
      RAISE EXCEPTION 'A valid transaction ID (at least 4 characters) is required for bKash or Nagad counter payments.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('txid:' || lower(v_txid)));

    IF EXISTS (
      SELECT 1
      FROM public.payments p
      WHERE lower(trim(COALESCE(p.transaction_id, ''))) = lower(v_txid)
        AND p.status IN ('submitted', 'paid')
    ) THEN
      RAISE EXCEPTION 'This transaction ID has already been used.';
    END IF;
  ELSIF v_method = 'cash' AND v_txid IS NOT NULL THEN
    RAISE EXCEPTION 'Cash counter payments must not include a transaction ID.';
  END IF;

  IF p_pickup_at IS NOT NULL AND p_pickup_at <= v_now THEN
    RAISE EXCEPTION 'Requested pickup time must be in the future.';
  END IF;

  v_order_type := CASE WHEN p_pickup_at IS NOT NULL THEN 'preorder' ELSE 'instant' END;
  v_pickup_mode := CASE WHEN p_pickup_at IS NOT NULL THEN 'fixed' ELSE 'flexible' END;
  v_idem_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_clean_name := NULLIF(trim(COALESCE(p_customer_name, '')), '');
  v_clean_phone := NULLIF(trim(COALESCE(p_customer_phone, '')), '');

  IF v_idem_key IS NOT NULL THEN
    SELECT *
    INTO v_existing
    FROM public.orders
    WHERE cafe_id = p_cafe_id
      AND order_source = 'shopkeeper_counter'
      AND idempotency_key = v_idem_key
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true,
        'idempotent_replay', true,
        'order_id', v_existing.id,
        'token_code', v_existing.token_code,
        'display_token_code', v_existing.display_token_code,
        'token_prefix_snapshot', v_existing.token_prefix_snapshot,
        'token_issue_date', v_existing.token_issue_date,
        'token_sequence', v_existing.token_sequence,
        'order_source', v_existing.order_source,
        'order_type', v_existing.order_type,
        'pickup_mode', v_existing.pickup_mode,
        'pickup_at', v_existing.pickup_at,
        'scheduled_start_at', v_existing.scheduled_start_at,
        'estimated_ready_at', v_existing.estimated_ready_at,
        'estimated_prep_minutes', v_existing.estimated_prep_minutes,
        'total_amount', round(v_existing.total_amount, 2),
        'status', v_existing.status
      );
    END IF;
  END IF;

  IF p_items IS NULL
     OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one food item is required.';
  END IF;

  FOR v_item_id, v_quantity IN
    SELECT (item ->> 'id')::uuid, (item ->> 'quantity')::integer
    FROM jsonb_array_elements(p_items) AS item
  LOOP
    IF v_quantity IS NULL OR v_quantity <= 0 OR v_quantity > 20 THEN
      RAISE EXCEPTION 'Item quantity must be between 1 and 20.';
    END IF;

    SELECT name, price, discount_percentage, cafe_id, is_available, is_active
    INTO v_item_name, v_item_price, v_discount_percentage, v_item_cafe_id, v_item_available, v_item_active
    FROM public.menu_items
    WHERE id = v_item_id;

    IF NOT FOUND OR v_item_cafe_id <> p_cafe_id THEN
      RAISE EXCEPTION 'All counter order items must belong to your cafe.';
    END IF;

    IF NOT v_item_active OR NOT v_item_available THEN
      RAISE EXCEPTION 'The food item "%" is currently unavailable.', v_item_name;
    END IF;

    v_discounted_price := round(
      v_item_price * (100 - COALESCE(v_discount_percentage, 0)) / 100,
      2
    );
    v_total := v_total + (v_discounted_price * v_quantity);
  END LOOP;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'Order total must be greater than zero.';
  END IF;

  v_prep_minutes := public.compute_items_prep_minutes(p_cafe_id, p_items);

  SELECT *
  INTO v_slot
  FROM public.find_kitchen_slot(
    p_cafe_id,
    v_prep_minutes,
    CASE WHEN v_pickup_mode = 'fixed' THEN p_pickup_at ELSE NULL END,
    NULL
  );

  IF v_pickup_mode = 'fixed' AND NOT COALESCE(v_slot.is_feasible, false) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SLOT_UNAVAILABLE',
      'message', 'Requested pickup time is unavailable because kitchen capacity is full.',
      'requested_pickup_at', p_pickup_at,
      'estimated_prep_minutes', v_prep_minutes,
      'next_available_slot_at', v_slot.next_available_slot_at
    );
  END IF;

  INSERT INTO public.orders (
    student_id,
    created_by,
    customer_name,
    customer_phone,
    student_phone,
    cafe_id,
    status,
    total_amount,
    payment_required_amount,
    cancellation_deadline_at,
    order_source,
    order_type,
    pickup_mode,
    pickup_at,
    scheduled_start_at,
    estimated_ready_at,
    estimated_prep_minutes,
    idempotency_key,
    fully_paid_at,
    bill_slip_ready_at
  )
  VALUES (
    NULL,
    v_user_id,
    v_clean_name,
    v_clean_phone,
    v_clean_phone,
    p_cafe_id,
    CASE WHEN v_pay_status = 'paid' THEN 'confirmed'::public.order_status ELSE 'payment_pending'::public.order_status END,
    round(v_total, 2),
    round(v_total, 2),
    NULL,
    'shopkeeper_counter',
    v_order_type,
    v_pickup_mode,
    CASE WHEN v_pickup_mode = 'fixed' THEN p_pickup_at ELSE NULL END,
    v_slot.scheduled_start_at,
    v_slot.estimated_ready_at,
    v_prep_minutes,
    v_idem_key,
    CASE WHEN v_pay_status = 'paid' THEN v_now ELSE NULL END,
    CASE WHEN v_pay_status = 'paid' THEN v_now ELSE NULL END
  )
  RETURNING id, token_code
  INTO v_order_id, v_token_code;

  FOR v_item_id, v_quantity IN
    SELECT (item ->> 'id')::uuid, (item ->> 'quantity')::integer
    FROM jsonb_array_elements(p_items) AS item
  LOOP
    SELECT price, discount_percentage
    INTO v_item_price, v_discount_percentage
    FROM public.menu_items
    WHERE id = v_item_id;

    v_discounted_price := round(
      v_item_price * (100 - COALESCE(v_discount_percentage, 0)) / 100,
      2
    );

    INSERT INTO public.order_items (
      order_id,
      menu_item_id,
      quantity,
      unit_price,
      subtotal,
      original_unit_price,
      discount_percentage
    )
    VALUES (
      v_order_id,
      v_item_id,
      v_quantity,
      v_discounted_price,
      round(v_discounted_price * v_quantity, 2),
      round(v_item_price, 2),
      COALESCE(v_discount_percentage, 0)
    );
  END LOOP;

  INSERT INTO public.payments (
    order_id,
    student_id,
    payment_stage,
    amount,
    cashout_fee_amount,
    charged_amount,
    payment_method,
    transaction_id,
    status,
    submitted_at,
    verified_at,
    confirmed_by
  )
  VALUES (
    v_order_id,
    NULL,
    'advance',
    round(v_total, 2),
    0,
    round(v_total, 2),
    v_method::public.payment_method,
    v_txid,
    v_pay_status::public.payment_status,
    v_now,
    CASE WHEN v_pay_status = 'paid' THEN v_now ELSE NULL END,
    CASE WHEN v_pay_status = 'paid' THEN v_user_id ELSE NULL END
  )
  RETURNING id INTO v_payment_id;

  v_display_token := public.allocate_daily_order_token(v_order_id);

  SELECT token_prefix_snapshot, token_issue_date, token_sequence
  INTO v_prefix, v_issue_date, v_sequence
  FROM public.orders
  WHERE id = v_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order_id,
    'payment_id', v_payment_id,
    'token_code', v_token_code,
    'display_token_code', v_display_token,
    'token_prefix_snapshot', v_prefix,
    'token_issue_date', v_issue_date,
    'token_sequence', v_sequence,
    'order_source', 'shopkeeper_counter',
    'order_type', v_order_type,
    'pickup_mode', v_pickup_mode,
    'pickup_at', CASE WHEN v_pickup_mode = 'fixed' THEN p_pickup_at ELSE NULL END,
    'scheduled_start_at', v_slot.scheduled_start_at,
    'estimated_ready_at', v_slot.estimated_ready_at,
    'estimated_prep_minutes', v_prep_minutes,
    'total_amount', round(v_total, 2),
    'total_paid', CASE WHEN v_pay_status = 'paid' THEN round(v_total, 2) ELSE 0 END,
    'remaining_due', CASE WHEN v_pay_status = 'paid' THEN 0 ELSE round(v_total, 2) END,
    'fully_paid', (v_pay_status = 'paid'),
    'bill_slip_ready', (v_pay_status = 'paid'),
    'payment_method', v_method,
    'transaction_id', v_txid,
    'payment_status', v_pay_status,
    'status', CASE WHEN v_pay_status = 'paid' THEN 'confirmed' ELSE 'payment_pending' END
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 12. REFUND SECURITY HARDENING + UNVERIFIED CLAIM REVIEW RPCS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_refund_advance_payment(
  p_payment_id uuid,
  p_original_transaction_id text,
  p_refund_code text,
  p_refund_method text,
  p_refund_transaction_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_role text;
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_secret public.payment_refund_secrets%ROWTYPE;
  v_refund_method text;
  v_original_tx text;
  v_input_code text;
  v_refund_tx text;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be logged in.';
  END IF;

  SELECT p.role INTO v_role
  FROM public.profiles p
  WHERE p.id = v_user_id;

  IF v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'Only shopkeeper or admin can process refunds.';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = v_payment.order_id;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to process refunds for another cafe.';
  END IF;

  IF v_payment.payment_stage <> 'advance' THEN
    RAISE EXCEPTION 'Only advance payments can be refunded.';
  END IF;

  IF v_payment.status <> 'refund_pending' THEN
    RAISE EXCEPTION 'This payment is not pending refund.';
  END IF;

  v_original_tx := upper(trim(coalesce(p_original_transaction_id, '')));
  v_input_code := upper(trim(coalesce(p_refund_code, '')));
  v_refund_method := lower(trim(coalesce(p_refund_method, '')));
  v_refund_tx := upper(trim(coalesce(p_refund_transaction_id, '')));

  IF v_original_tx = '' THEN
    RAISE EXCEPTION 'Original payment transaction ID is required.';
  END IF;

  IF v_input_code = '' OR v_input_code !~ '^[A-Z0-9]{6}$' THEN
    RAISE EXCEPTION 'Refund secret code must be exactly 6 letters or numbers.';
  END IF;

  IF v_refund_method NOT IN ('cash', 'bkash') THEN
    RAISE EXCEPTION 'Refund method must be Cash or bKash.';
  END IF;

  IF v_refund_method = 'bkash' AND v_refund_tx = '' THEN
    RAISE EXCEPTION 'New bKash refund transaction ID is required.';
  END IF;

  IF v_refund_method = 'cash' AND v_refund_tx <> '' THEN
    RAISE EXCEPTION 'Cash refund must not have a refund transaction ID.';
  END IF;

  IF upper(trim(coalesce(v_payment.transaction_id, ''))) <> v_original_tx THEN
    RAISE EXCEPTION 'Original payment transaction ID does not match.';
  END IF;

  SELECT *
  INTO v_secret
  FROM public.payment_refund_secrets
  WHERE payment_id = v_payment.id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.payment_refund_secrets (payment_id, student_id, secret_code)
    VALUES (v_payment.id, v_payment.student_id, public.generate_refund_secret_code())
    RETURNING * INTO v_secret;

    RAISE EXCEPTION 'Refund security record was missing for this payment. A new secret code was generated. Please refresh and use the new code.';
  END IF;

  IF v_secret.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'This refund secret code has already been used.';
  END IF;

  IF v_secret.locked_until IS NOT NULL AND v_secret.locked_until > now() THEN
    RAISE EXCEPTION 'Too many invalid refund attempts. Please try again later.';
  END IF;

  IF v_secret.secret_code <> v_input_code THEN
    UPDATE public.payment_refund_secrets
    SET
      attempt_count = attempt_count + 1,
      locked_until = CASE
        WHEN attempt_count + 1 >= 5 THEN now() + interval '10 minutes'
        ELSE locked_until
      END
    WHERE payment_id = v_payment.id;

    RAISE EXCEPTION 'Invalid refund secret code.';
  END IF;

  PERFORM public.refund_advance_payment(v_payment.id);

  UPDATE public.payments
  SET
    refund_status = 'refunded',
    refund_method = v_refund_method,
    refund_transaction_id = CASE WHEN v_refund_method = 'bkash' THEN v_refund_tx ELSE NULL END,
    refunded_at = COALESCE(refunded_at, now()),
    updated_at = now()
  WHERE id = v_payment.id;

  UPDATE public.refund_history
  SET
    refund_method = v_refund_method,
    refund_transaction_id = CASE WHEN v_refund_method = 'bkash' THEN v_refund_tx ELSE NULL END
  WHERE payment_id = v_payment.id;

  UPDATE public.payment_refund_secrets
  SET
    used_at = now(),
    used_by = v_user_id
  WHERE payment_id = v_payment.id;

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', v_payment.id,
    'refund_status', 'refunded',
    'refund_method', v_refund_method,
    'refund_transaction_id', CASE WHEN v_refund_method = 'bkash' THEN v_refund_tx ELSE NULL END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_refund_review_claims()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_role public.user_role;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = v_user_id;

  IF v_role IS NULL OR v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'You are not allowed to view refund review claims.';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'payment_id', p.id,
        'order_id', o.id,
        'cafe_id', o.cafe_id,
        'token_code', COALESCE(o.display_token_code, o.token_code),
        'amount', round(p.amount, 2),
        'charged_amount', round(p.charged_amount, 2),
        'payment_method', p.payment_method,
        'transaction_id', p.transaction_id,
        'payment_status', p.status,
        'refund_status', p.refund_status,
        'claim_type', CASE
          WHEN p.status = 'refund_pending' THEN 'confirmed_refund_pending'
          ELSE 'unverified_claim'
        END,
        'refund_note', p.refund_note,
        'submitted_at', p.submitted_at,
        'refund_requested_at', p.refund_requested_at,
        'cancelled_at', o.cancelled_at,
        'cancellation_reason', o.cancellation_reason
      ) ORDER BY COALESCE(p.refund_requested_at, p.updated_at) DESC
    )
    FROM public.payments p
    JOIN public.orders o ON o.id = p.order_id
    WHERE p.payment_stage = 'advance'
      AND (
        p.status = 'refund_pending'
        OR (p.status = 'failed' AND p.refund_status = 'review_required')
      )
      AND (v_role = 'admin' OR public.current_user_owns_cafe(o.cafe_id))
  ), '[]'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION public.resolve_unverified_payment_claim(
  p_payment_id uuid,
  p_money_received boolean,
  p_note text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_user_id uuid;
  v_role public.user_role;
  v_payment public.payments%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_note text;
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
    RAISE EXCEPTION 'You are not allowed to resolve payment claims.';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment claim not found.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = v_payment.order_id;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to resolve payment claims for another cafe.';
  END IF;

  IF v_payment.status <> 'failed' OR v_payment.refund_status <> 'review_required' THEN
    RAISE EXCEPTION 'This payment is not an unverified cancelled claim awaiting review.';
  END IF;

  v_note := NULLIF(trim(COALESCE(p_note, '')), '');

  IF p_money_received THEN
    -- Money genuinely arrived before cancellation -> move into Refund Management queue.
    UPDATE public.payments
    SET
      status = 'refund_pending',
      refund_status = 'refund_pending',
      confirmed_by = v_user_id,
      refund_note = COALESCE(v_note, 'Shopkeeper confirmed funds arrived on cancelled pre-order; queued for refund.'),
      updated_at = v_now
    WHERE id = v_payment.id;

    IF v_payment.student_id IS NOT NULL THEN
      INSERT INTO public.payment_refund_secrets (payment_id, student_id, secret_code)
      VALUES (v_payment.id, v_payment.student_id, public.generate_refund_secret_code())
      ON CONFLICT (payment_id) DO NOTHING;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment.id,
      'payment_status', 'refund_pending',
      'refund_status', 'refund_pending'
    );
  ELSE
    -- Money never arrived -> close claim with NO refund created.
    UPDATE public.payments
    SET
      refund_status = 'not_received',
      refund_note = COALESCE(v_note, 'Shopkeeper verified payment was not received; no refund required.'),
      updated_at = v_now
    WHERE id = v_payment.id;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment.id,
      'payment_status', 'failed',
      'refund_status', 'not_received'
    );
  END IF;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 13. EXPLICIT FUNCTION PERMISSIONS (NO ANON EXECUTION)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.submit_manual_payment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_manual_payment(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_student_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_student_order(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.prepare_instant_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_instant_order(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.start_preparing_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_preparing_order(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_pending_order_by_shopkeeper(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_pending_order_by_shopkeeper(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.reject_advance_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_advance_payment(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.update_shopkeeper_order_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shopkeeper_order_status(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_student_remaining_payment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_remaining_payment(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_remaining_payment_received(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_remaining_payment_received(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.reject_remaining_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_remaining_payment(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.collect_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collect_order(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.create_shopkeeper_counter_order(uuid, jsonb, text, text, text, text, timestamptz, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shopkeeper_counter_order(uuid, jsonb, text, text, text, text, timestamptz, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.process_refund_advance_payment(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_refund_advance_payment(uuid, text, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_refund_review_claims() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_refund_review_claims() TO authenticated;

REVOKE ALL ON FUNCTION public.resolve_unverified_payment_claim(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_unverified_payment_claim(uuid, boolean, text) TO authenticated;
