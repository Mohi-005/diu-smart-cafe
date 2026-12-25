/* ============================================================================
   PHASE 40: ENFORCE PRE-ORDER CANCELLATION WINDOW BEFORE PREPARATION
   ----------------------------------------------------------------------------
   Additive, idempotent hotfix migration.

   Fixes the server-side gap in `public.prepare_instant_order(uuid)` where an
   authenticated Shopkeeper/Admin could start preparing a pending Pre-order
   (and confirm its submitted advance payment) before the Student's existing
   server-authoritative `orders.cancellation_deadline_at` window expired.

   Behavior preserved:
   - Exact same function signature, return type, SECURITY DEFINER, and
     `search_path TO 'public', 'auth'`.
   - Exact same role, auth, cafe-ownership (`current_user_owns_cafe`),
     `FOR UPDATE` row locking, idempotency, payment verification, and
     Student Instant Buy setup behavior.
   - `start_preparing_order(uuid)` and `update_shopkeeper_order_status(uuid, text)`
     already delegate to `prepare_instant_order(uuid)`, so all three entry
     points enforce this guard automatically.
   - Instant Buy (`order_type = 'instant'`) and Counter POS
     (`order_source = 'shopkeeper_counter'`) orders are completely unaffected.
   - `cancel_student_order(uuid)` and `cancel_pending_order_by_shopkeeper(uuid, text)`
     remain unchanged and functional during and after the countdown.

   Safety:
   - Does NOT modify `phase-38-order-payment-lifecycle.sql` or any prior migration.
   - Does NOT drop or weaken any existing grants, RLS policies, or functions.
   - STAGING FIRST. Do NOT apply to Production without explicit approval.
   ============================================================================ */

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

    -- Enforce server-authoritative student cancellation window before starting prep.
    -- Matches cancel_student_order() boundary (`v_now > cancellation_deadline_at` = expired).
    -- Instant Buy and Counter POS orders are exempt (and normally have NULL deadline).
    IF v_order.status IN ('payment_pending', 'confirmed')
       AND v_order.order_source IS DISTINCT FROM 'shopkeeper_counter'
       AND v_order.order_type IS DISTINCT FROM 'instant'
       AND v_order.cancellation_deadline_at IS NOT NULL
       AND v_now <= v_order.cancellation_deadline_at
    THEN
      RAISE EXCEPTION
        'Cannot start preparing while the student cancellation window is still active. Please wait until the countdown expires.';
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

REVOKE ALL ON FUNCTION public.prepare_instant_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_instant_order(uuid) TO authenticated;
