/* ============================================================================
   DIU SMART CAFE — PHASE 35
   Order Engine, Atomic Daily Tokens, Pre-Order Scheduling, Payment Security
   & Popular Cafes Aggregate RPC

   File:    supabase/phase-35-order-token-scheduling.sql
   Depends: supabase/phase-34-smart-cafe-foundation-security.sql
   Target:  Live Supabase project mpltgjwrxgsqiqpcahji (PostgreSQL 17.12)
   Status:  PREPARED LOCALLY — DO NOT RUN AUTOMATICALLY

   IMPORTANT DEPLOYMENT NOTES:
   1. Apply Phase 34 (phase-34-smart-cafe-foundation-security.sql) FIRST.
      This migration verifies Phase 34 prerequisites explicitly and aborts
      if they are missing.
   2. Uses approved Phase 34 column names strictly:
        - public.menu_items.preparation_minutes (default 5)
        - public.orders.prep_started_at
   3. Does NOT delete, truncate, reset, or modify historical orders,
      historical tokens (orders.token_code), payments, users, or cafes.
   4. Fixes ALL four live auto-confirmation vulnerabilities:
        - submit_manual_payment(uuid, text, text)
        - submit_manual_order_payment(uuid, text, text, text)
        - submit_advance_payment(uuid, payment_method, text)
        - submit_instant_cash_payment(uuid)
      Submitting a manual TrxID or online cash request NEVER marks a payment
      as 'paid' or an order as 'confirmed'. Staff verification via
      verify_advance_payment(uuid) is required.
   5. Preserves existing RLS policies, tenant isolation, and live RPC
      signatures while adding:
        - create_online_order_scheduled(...)
        - create_shopkeeper_counter_order(...)
        - reschedule_student_preorder(uuid, timestamptz)
        - reject_advance_payment(uuid, text)
        - get_popular_cafes_by_sales(integer)  [safe public aggregate RPC]
   ============================================================================ */

BEGIN;

/* ============================================================================
   0. PREREQUISITE CHECK (PHASE 34 MUST BE APPLIED FIRST)
   ============================================================================ */

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'cafes' AND column_name = 'token_prefix'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'cafes' AND column_name = 'preparation_capacity'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'menu_items' AND column_name = 'preparation_minutes'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'display_token_code'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'prep_started_at'
  ) OR to_regclass('public.cafe_daily_token_counters') IS NULL
    OR to_regprocedure('public.allocate_daily_order_token(uuid)') IS NULL
  THEN
    RAISE EXCEPTION
      'Phase 35 requires Phase 34 (phase-34-smart-cafe-foundation-security.sql) to be applied first.';
  END IF;
END;
$$;


/* ============================================================================
   1. SCHEMA EXTENSIONS FOR SCHEDULING, IDEMPOTENCY & COUNTER ORDERS
   ----------------------------------------------------------------------------
   All new columns are nullable or defaulted safely so historical rows stay
   untouched and fully valid.
   ============================================================================ */

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS customer_phone text,
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pickup_mode text NOT NULL DEFAULT 'flexible',
  ADD COLUMN IF NOT EXISTS scheduled_start_at timestamptz,
  ADD COLUMN IF NOT EXISTS estimated_prep_minutes integer,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

-- Allow NULL student_id strictly for walk-in shopkeeper counter orders.
-- Online student orders must ALWAYS have student_id NOT NULL.
ALTER TABLE public.orders
  ALTER COLUMN student_id DROP NOT NULL;

ALTER TABLE public.payments
  ALTER COLUMN student_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_pickup_mode_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_pickup_mode_check
      CHECK (pickup_mode IN ('fixed', 'flexible'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_estimated_prep_minutes_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_estimated_prep_minutes_check
      CHECK (
        estimated_prep_minutes IS NULL
        OR (estimated_prep_minutes >= 1 AND estimated_prep_minutes <= 600)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_student_id_required_for_online_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_student_id_required_for_online_check
      CHECK (order_source = 'shopkeeper_counter' OR student_id IS NOT NULL);
  END IF;
END;
$$;

-- Safe idempotency key uniqueness per cafe.
CREATE UNIQUE INDEX IF NOT EXISTS orders_cafe_idempotency_key_unique_idx
  ON public.orders (cafe_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Fast lookup for active kitchen reservations during slot calculation.
CREATE INDEX IF NOT EXISTS idx_orders_cafe_schedule_active
  ON public.orders (cafe_id, scheduled_start_at, estimated_ready_at)
  WHERE status IN ('confirmed', 'preparing')
    AND scheduled_start_at IS NOT NULL
    AND estimated_ready_at IS NOT NULL;

-- Fast non-unique index for case-insensitive duplicate transaction ID lookups.
-- (Non-unique so legacy rows can never break migration deployment; advisory
-- locks inside payment RPCs serialize concurrent TrxID submissions.)
CREATE INDEX IF NOT EXISTS idx_payments_txid_normalized_active
  ON public.payments (lower(trim(transaction_id)))
  WHERE transaction_id IS NOT NULL
    AND status IN ('submitted', 'paid');

-- Fast aggregate index for Popular Cafes completed sales lookup.
CREATE INDEX IF NOT EXISTS idx_orders_collected_by_cafe
  ON public.orders (cafe_id)
  WHERE status = 'collected';


/* ============================================================================
   2. TRIGGER HARDENING FOR WALK-IN COUNTER ORDERS
   ----------------------------------------------------------------------------
   Preserves 100% of existing student_online behavior while allowing
   shopkeeper_counter orders with student_id = NULL and explicit single
   payment record creation.
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.set_order_student_contact()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.student_id IS NOT NULL THEN
    SELECT p.phone_number
    INTO NEW.student_phone
    FROM public.profiles p
    WHERE p.id = NEW.student_id;
  ELSIF NEW.student_phone IS NULL AND NEW.customer_phone IS NOT NULL THEN
    NEW.student_phone := NEW.customer_phone;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_frozen_student_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.student_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = NEW.student_id
      AND role = 'student'
      AND is_frozen = true
  ) THEN
    RAISE EXCEPTION
      'Your student account is currently frozen. You cannot create a new order.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_payment_for_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_advance_percentage numeric;
  v_amount numeric;
BEGIN
  -- Shopkeeper counter orders insert their exact payment record explicitly.
  IF NEW.order_source = 'shopkeeper_counter' THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(advance_payment_percent, 50)
  INTO v_advance_percentage
  FROM public.cafes
  WHERE id = NEW.cafe_id;

  IF v_advance_percentage IS NULL THEN
    v_advance_percentage := 50;
  END IF;

  IF v_advance_percentage < 0 OR v_advance_percentage > 100 THEN
    RAISE EXCEPTION 'Invalid cafe advance payment percentage.';
  END IF;

  v_amount := round(NEW.total_amount * v_advance_percentage / 100, 2);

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
    NEW.id,
    NEW.student_id,
    'advance',
    v_amount,
    0,
    v_amount,
    'unpaid'
  );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_advance_payment_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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

    -- Walk-in counter orders have no student self-service refund secret.
    IF NEW.student_id IS NULL OR v_order_source = 'shopkeeper_counter' THEN
      RETURN NEW;
    END IF;

    -- Full payment = Instant Buy (no 5-minute cancellation waiting window).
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

    -- Do NOT start the 5-minute cancellation lock before staff verifies payment;
    -- verify_advance_payment sets cancellation_deadline_at = now() + 5 minutes.
    UPDATE public.orders
    SET cancellation_deadline_at = NULL
    WHERE id = NEW.order_id
      AND student_id = NEW.student_id;
  END IF;

  RETURN NEW;
END;
$$;


/* ============================================================================
   3. DETERMINISTIC PRE-ORDER SCHEDULING ENGINE (INTERNAL HELPERS — NO AI)
   ----------------------------------------------------------------------------
   - Uses menu_items.preparation_minutes (default 5).
   - Respects cafes.preparation_capacity (default 1).
   - Fixed pickup bookings: verified against ALL confirmed/preparing windows;
     never delays an existing confirmed pickup commitment.
   - Flexible bookings: fills the earliest feasible gap (including gaps before
     later fixed bookings).
   - Serialized per cafe via transaction-scoped advisory lock to eliminate
     double-booking races.
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.compute_items_prep_minutes(
  p_cafe_id uuid,
  p_items jsonb
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_minutes integer := 0;
BEGIN
  SELECT COALESCE(
    SUM(COALESCE(mi.preparation_minutes, 5) * GREATEST((item ->> 'quantity')::integer, 1)),
    5
  )::integer
  INTO v_total_minutes
  FROM jsonb_array_elements(p_items) AS item
  JOIN public.menu_items mi
    ON mi.id = (item ->> 'id')::uuid
   AND mi.cafe_id = p_cafe_id;

  IF v_total_minutes IS NULL OR v_total_minutes < 1 THEN
    v_total_minutes := 5;
  END IF;

  RETURN LEAST(v_total_minutes, 600);
END;
$$;

CREATE OR REPLACE FUNCTION public.find_kitchen_slot(
  p_cafe_id uuid,
  p_duration_minutes integer,
  p_requested_pickup_at timestamptz DEFAULT NULL,
  p_exclude_order_id uuid DEFAULT NULL
)
RETURNS TABLE (
  is_feasible boolean,
  scheduled_start_at timestamptz,
  estimated_ready_at timestamptz,
  next_available_slot_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_capacity integer;
  v_duration interval;
  v_now timestamptz;
  v_req_start timestamptz;
  v_req_end timestamptz;
  v_fixed_ok boolean := false;
  v_cand_start timestamptz;
  v_cand_end timestamptz;
  v_max_overlap integer;
  v_found_start timestamptz;
  v_found_end timestamptz;
  v_search_from timestamptz;
BEGIN
  -- Serialize scheduling decisions per cafe within the current transaction.
  PERFORM pg_advisory_xact_lock(hashtext('schedule:' || p_cafe_id::text));

  SELECT GREATEST(COALESCE(c.preparation_capacity, 1), 1)
  INTO v_capacity
  FROM public.cafes c
  WHERE c.id = p_cafe_id;

  IF v_capacity IS NULL THEN
    RAISE EXCEPTION 'Cafe not found.';
  END IF;

  v_duration := make_interval(mins => LEAST(GREATEST(COALESCE(p_duration_minutes, 5), 1), 600));
  v_now := now();

  /* ---------------------------------------------------------
     FIXED PICKUP CHECK
     Check whether [requested_pickup_at - duration, requested_pickup_at]
     starts at/after now() and stays strictly under capacity at
     every instant inside the interval (sweep-line check at start
     and every overlapping reservation start).
  --------------------------------------------------------- */
  IF p_requested_pickup_at IS NOT NULL THEN
    v_req_end := p_requested_pickup_at;
    v_req_start := v_req_end - v_duration;

    IF v_req_end > v_now AND v_req_start >= v_now THEN
      SELECT COALESCE(MAX(overlap_cnt), 0)
      INTO v_max_overlap
      FROM (
        SELECT COUNT(*)::integer AS overlap_cnt
        FROM (
          SELECT v_req_start AS pt
          UNION
          SELECT o.scheduled_start_at AS pt
          FROM public.orders o
          WHERE o.cafe_id = p_cafe_id
            AND o.id IS DISTINCT FROM p_exclude_order_id
            AND o.status IN ('confirmed', 'preparing')
            AND o.scheduled_start_at IS NOT NULL
            AND o.estimated_ready_at IS NOT NULL
            AND o.scheduled_start_at > v_req_start
            AND o.scheduled_start_at < v_req_end
        ) pts
        JOIN public.orders r
          ON r.cafe_id = p_cafe_id
         AND r.id IS DISTINCT FROM p_exclude_order_id
         AND r.status IN ('confirmed', 'preparing')
         AND r.scheduled_start_at IS NOT NULL
         AND r.estimated_ready_at IS NOT NULL
         AND r.scheduled_start_at <= pts.pt
         AND r.estimated_ready_at > pts.pt
        GROUP BY pts.pt
      ) checks;

      IF COALESCE(v_max_overlap, 0) < v_capacity THEN
        v_fixed_ok := true;
        RETURN QUERY SELECT true, v_req_start, v_req_end, v_req_end;
        RETURN;
      END IF;
    END IF;

    -- Requested fixed pickup time is too soon or full; compute earliest
    -- feasible alternative without delaying any confirmed commitment.
    v_search_from := GREATEST(v_now, COALESCE(v_req_start, v_now));
  ELSE
    v_search_from := v_now;
  END IF;

  /* ---------------------------------------------------------
     EARLIEST FEASIBLE SLOT SCAN (also performs gap-filling)
     Candidate start instants: v_search_from plus every active
     reservation's estimated_ready_at >= v_search_from.
  --------------------------------------------------------- */
  FOR v_cand_start IN
    SELECT DISTINCT pt
    FROM (
      SELECT v_search_from AS pt
      UNION
      SELECT o.estimated_ready_at AS pt
      FROM public.orders o
      WHERE o.cafe_id = p_cafe_id
        AND o.id IS DISTINCT FROM p_exclude_order_id
        AND o.status IN ('confirmed', 'preparing')
        AND o.scheduled_start_at IS NOT NULL
        AND o.estimated_ready_at IS NOT NULL
        AND o.estimated_ready_at >= v_search_from
    ) candidates
    ORDER BY pt ASC
  LOOP
    v_cand_end := v_cand_start + v_duration;

    SELECT COALESCE(MAX(overlap_cnt), 0)
    INTO v_max_overlap
    FROM (
      SELECT COUNT(*)::integer AS overlap_cnt
      FROM (
        SELECT v_cand_start AS pt
        UNION
        SELECT o.scheduled_start_at AS pt
        FROM public.orders o
        WHERE o.cafe_id = p_cafe_id
          AND o.id IS DISTINCT FROM p_exclude_order_id
          AND o.status IN ('confirmed', 'preparing')
          AND o.scheduled_start_at IS NOT NULL
          AND o.estimated_ready_at IS NOT NULL
          AND o.scheduled_start_at > v_cand_start
          AND o.scheduled_start_at < v_cand_end
      ) pts
      JOIN public.orders r
        ON r.cafe_id = p_cafe_id
       AND r.id IS DISTINCT FROM p_exclude_order_id
       AND r.status IN ('confirmed', 'preparing')
       AND r.scheduled_start_at IS NOT NULL
       AND r.estimated_ready_at IS NOT NULL
       AND r.scheduled_start_at <= pts.pt
       AND r.estimated_ready_at > pts.pt
      GROUP BY pts.pt
    ) checks;

    IF COALESCE(v_max_overlap, 0) < v_capacity THEN
      v_found_start := v_cand_start;
      v_found_end := v_cand_end;
      EXIT;
    END IF;
  END LOOP;

  -- Fallback if no candidate found (should not occur for finite reservations).
  IF v_found_start IS NULL THEN
    v_found_start := v_search_from;
    v_found_end := v_search_from + v_duration;
  END IF;

  IF p_requested_pickup_at IS NOT NULL THEN
    RETURN QUERY SELECT v_fixed_ok, NULL::timestamptz, NULL::timestamptz, v_found_end;
  ELSE
    RETURN QUERY SELECT true, v_found_start, v_found_end, v_found_end;
  END IF;
END;
$$;


/* ============================================================================
   4. ONLINE ORDER CREATION (DAILY TOKEN + SCHEDULING INTEGRATED)
   ----------------------------------------------------------------------------
   - Preserves existing create_pending_order(uuid, jsonb),
     create_pending_order_secure(uuid, jsonb), create_student_order(uuid, jsonb)
     signatures and integrates allocate_daily_order_token(uuid).
   - Adds create_online_order_scheduled(...) supporting both fixed and flexible
     pre-orders, instant buy, and idempotency keys.
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.create_online_order_scheduled(
  p_cafe_id uuid,
  p_items jsonb,
  p_order_type text DEFAULT 'preorder',
  p_pickup_at timestamptz DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_order_id uuid;
  v_existing public.orders%ROWTYPE;
  v_token_code text;
  v_display_token text;
  v_prefix text;
  v_issue_date date;
  v_sequence integer;

  v_order_type text;
  v_pickup_mode text;
  v_idem_key text;
  v_prep_minutes integer;
  v_slot record;

  v_total numeric(10,2) := 0;
  v_advance numeric(10,2);
  v_advance_percentage numeric;

  v_item_id uuid;
  v_quantity integer;
  v_item_name text;
  v_item_price numeric(10,2);
  v_discount_percentage numeric(5,2);
  v_discounted_price numeric(10,2);
  v_item_cafe_id uuid;
  v_item_available boolean;
  v_item_active boolean;
BEGIN
  -- 1. Auth & active unfrozen student check
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be logged in to place an order.';
  END IF;

  IF NOT public.current_user_is_active_student() THEN
    RAISE EXCEPTION
      'Your student account is currently frozen or not permitted to place an order.';
  END IF;

  -- 2. Normalize inputs
  v_order_type := lower(trim(COALESCE(p_order_type, 'preorder')));
  IF v_order_type NOT IN ('instant', 'preorder') THEN
    RAISE EXCEPTION 'Invalid order type. Use preorder or instant.';
  END IF;

  IF v_order_type = 'instant' AND p_pickup_at IS NOT NULL THEN
    RAISE EXCEPTION 'Instant Buy orders cannot specify a future pickup time.';
  END IF;

  IF p_pickup_at IS NOT NULL AND p_pickup_at <= now() THEN
    RAISE EXCEPTION 'Requested pickup time must be in the future.';
  END IF;

  v_pickup_mode := CASE
    WHEN v_order_type = 'preorder' AND p_pickup_at IS NOT NULL THEN 'fixed'
    ELSE 'flexible'
  END;

  v_idem_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');

  -- 3. Cafe validation
  IF p_cafe_id IS NULL THEN
    RAISE EXCEPTION 'Cafe is required.';
  END IF;

  SELECT COALESCE(advance_payment_percent, 50)
  INTO v_advance_percentage
  FROM public.cafes
  WHERE id = p_cafe_id
    AND is_active = true
    AND status = 'active';

  IF v_advance_percentage IS NULL THEN
    RAISE EXCEPTION 'Selected cafe is not available.';
  END IF;

  IF v_advance_percentage < 0 OR v_advance_percentage > 100 THEN
    RAISE EXCEPTION 'Invalid cafe advance payment percentage.';
  END IF;

  -- 4. Idempotency check (safe retries without duplicate orders or tokens)
  IF v_idem_key IS NOT NULL THEN
    SELECT *
    INTO v_existing
    FROM public.orders
    WHERE cafe_id = p_cafe_id
      AND student_id = v_user_id
      AND idempotency_key = v_idem_key
    LIMIT 1;

    IF FOUND THEN
      SELECT amount INTO v_advance
      FROM public.payments
      WHERE order_id = v_existing.id
        AND payment_stage = 'advance'
      ORDER BY created_at DESC
      LIMIT 1;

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
        'advance_amount', round(COALESCE(v_advance, 0), 2),
        'status', v_existing.status,
        'cancellation_deadline_at', v_existing.cancellation_deadline_at
      );
    END IF;
  END IF;

  -- 5. Cart validation & server-side pricing
  IF p_items IS NULL
     OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Your cart is empty.';
  END IF;

  FOR v_item_id, v_quantity IN
    SELECT
      (item ->> 'id')::uuid,
      (item ->> 'quantity')::integer
    FROM jsonb_array_elements(p_items) AS item
  LOOP
    IF v_quantity IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION 'Invalid item quantity.';
    END IF;

    IF v_quantity > 20 THEN
      RAISE EXCEPTION 'Maximum quantity per food item is 20.';
    END IF;

    SELECT name, price, discount_percentage, cafe_id, is_available, is_active
    INTO v_item_name, v_item_price, v_discount_percentage, v_item_cafe_id, v_item_available, v_item_active
    FROM public.menu_items
    WHERE id = v_item_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected food item no longer exists.';
    END IF;

    IF v_item_cafe_id <> p_cafe_id THEN
      RAISE EXCEPTION 'All items in one order must come from the same cafe.';
    END IF;

    IF NOT v_item_active THEN
      RAISE EXCEPTION 'The food item "%" is no longer available for ordering.', v_item_name;
    END IF;

    IF NOT v_item_available THEN
      RAISE EXCEPTION 'The food item "%" is currently sold out.', v_item_name;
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

  -- 6. Deterministic kitchen slot check BEFORE creating order or consuming token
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
      'message', 'The requested pickup time is unavailable because kitchen capacity is full.',
      'requested_pickup_at', p_pickup_at,
      'estimated_prep_minutes', v_prep_minutes,
      'next_available_slot_at', v_slot.next_available_slot_at
    );
  END IF;

  -- 7. Create order (cancellation_deadline_at stays NULL until payment submission)
  v_advance := CASE
    WHEN v_order_type = 'instant' THEN round(v_total, 2)
    ELSE round(v_total * v_advance_percentage / 100, 2)
  END;

  INSERT INTO public.orders (
    student_id,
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
    idempotency_key
  )
  VALUES (
    v_user_id,
    p_cafe_id,
    'payment_pending',
    round(v_total, 2),
    v_advance,
    NULL,
    'student_online',
    v_order_type,
    v_pickup_mode,
    CASE WHEN v_pickup_mode = 'fixed' THEN p_pickup_at ELSE NULL END,
    v_slot.scheduled_start_at,
    v_slot.estimated_ready_at,
    v_prep_minutes,
    v_idem_key
  )
  RETURNING id, token_code
  INTO v_order_id, v_token_code;

  -- 8. Insert order item price snapshots
  FOR v_item_id, v_quantity IN
    SELECT
      (item ->> 'id')::uuid,
      (item ->> 'quantity')::integer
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

  -- 9. For Instant Buy, upgrade the trigger-created advance payment row to 100%
  IF v_order_type = 'instant' THEN
    UPDATE public.payments
    SET
      amount = round(v_total, 2),
      cashout_fee_amount = 0,
      charged_amount = round(v_total, 2),
      status = 'unpaid',
      updated_at = now()
    WHERE order_id = v_order_id
      AND payment_stage = 'advance';
  END IF;

  -- 10. Atomically allocate daily cafe token (Asia/Dhaka creation date)
  v_display_token := public.allocate_daily_order_token(v_order_id);

  SELECT token_prefix_snapshot, token_issue_date, token_sequence
  INTO v_prefix, v_issue_date, v_sequence
  FROM public.orders
  WHERE id = v_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order_id,
    'token_code', v_token_code,
    'display_token_code', v_display_token,
    'token_prefix_snapshot', v_prefix,
    'token_issue_date', v_issue_date,
    'token_sequence', v_sequence,
    'order_source', 'student_online',
    'order_type', v_order_type,
    'pickup_mode', v_pickup_mode,
    'pickup_at', CASE WHEN v_pickup_mode = 'fixed' THEN p_pickup_at ELSE NULL END,
    'scheduled_start_at', v_slot.scheduled_start_at,
    'estimated_ready_at', v_slot.estimated_ready_at,
    'estimated_prep_minutes', v_prep_minutes,
    'total_amount', round(v_total, 2),
    'advance_amount', v_advance,
    'status', 'payment_pending',
    'cancellation_deadline_at', NULL
  );
END;
$$;

-- Preserve existing create_pending_order(uuid, jsonb) signature and delegate to
-- the unified token + scheduling engine so every legacy caller gets daily tokens.
CREATE OR REPLACE FUNCTION public.create_pending_order(
  p_cafe_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN public.create_online_order_scheduled(
    p_cafe_id,
    p_items,
    'preorder',
    NULL,
    NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_pending_order_secure(
  p_cafe_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF NOT public.current_user_is_active_student() THEN
    RAISE EXCEPTION
      'Your student account is currently frozen. You cannot place a new order.';
  END IF;

  RETURN public.create_pending_order(p_cafe_id, p_items);
END;
$$;

-- Preserve legacy create_student_order(uuid, jsonb) signature while enforcing
-- daily token allocation, frozen-student check, and server-side discount pricing.
CREATE OR REPLACE FUNCTION public.create_student_order(
  p_cafe_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_normalized_items jsonb;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be logged in to place an order.';
  END IF;

  IF NOT public.current_user_is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts can place orders.';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', COALESCE(item ->> 'id', item ->> 'menu_item_id'),
        'quantity', (item ->> 'quantity')::integer
      )
    ),
    '[]'::jsonb
  )
  INTO v_normalized_items
  FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) AS item;

  v_result := public.create_online_order_scheduled(
    p_cafe_id,
    v_normalized_items,
    'preorder',
    NULL,
    NULL
  );

  RETURN jsonb_build_object(
    'order_id', v_result -> 'order_id',
    'token_code', v_result -> 'token_code',
    'display_token_code', v_result -> 'display_token_code',
    'token_issue_date', v_result -> 'token_issue_date',
    'token_sequence', v_result -> 'token_sequence',
    'total_amount', v_result -> 'total_amount',
    'payment_required_amount', v_result -> 'advance_amount',
    'cancellation_deadline_at', NULL
  );
END;
$$;


/* ============================================================================
   5. CHANNEL 3: SHOPKEEPER COUNTER ORDER CREATION (SAME DAILY TOKEN ENGINE)
   ----------------------------------------------------------------------------
   - Authorized shopkeeper (must own cafe) or admin only.
   - Shares the EXACT same per-(cafe_id, Asia/Dhaka date) daily token sequence.
   - Walk-in customers require no student account (student_id = NULL).
   - Creates exactly one payment record (trigger skips shopkeeper_counter).
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.create_shopkeeper_counter_order(
  p_cafe_id uuid,
  p_items jsonb,
  p_payment_method text DEFAULT 'cash',
  p_payment_status text DEFAULT 'paid',
  p_customer_name text DEFAULT NULL,
  p_customer_phone text DEFAULT NULL,
  p_pickup_at timestamptz DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_transaction_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
BEGIN
  -- 1. Auth & role/ownership enforcement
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

  -- 2. Normalize & validate payment inputs
  v_method := lower(trim(COALESCE(p_payment_method, 'cash')));
  IF v_method NOT IN ('cash', 'bkash', 'nagad') THEN
    RAISE EXCEPTION 'Counter order payment method must be cash, bkash, or nagad.';
  END IF;

  v_pay_status := lower(trim(COALESCE(p_payment_status, 'paid')));
  IF v_pay_status NOT IN ('paid', 'pending', 'submitted') THEN
    RAISE EXCEPTION 'Counter order payment status must be paid, pending, or submitted.';
  END IF;

  v_txid := NULLIF(trim(COALESCE(p_transaction_id, '')), '');

  IF v_method IN ('bkash', 'nagad') THEN
    IF v_txid IS NULL OR char_length(v_txid) < 4 THEN
      RAISE EXCEPTION 'A valid transaction ID (at least 4 characters) is required for bKash or Nagad counter payments.';
    END IF;

    -- Serialize concurrent submissions of the same transaction ID across all channels.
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

  IF p_pickup_at IS NOT NULL AND p_pickup_at <= now() THEN
    RAISE EXCEPTION 'Requested pickup time must be in the future.';
  END IF;

  v_order_type := CASE WHEN p_pickup_at IS NOT NULL THEN 'preorder' ELSE 'instant' END;
  v_pickup_mode := CASE WHEN p_pickup_at IS NOT NULL THEN 'fixed' ELSE 'flexible' END;
  v_idem_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_clean_name := NULLIF(trim(COALESCE(p_customer_name, '')), '');
  v_clean_phone := NULLIF(trim(COALESCE(p_customer_phone, '')), '');

  -- 3. Idempotency replay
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

  -- 4. Validate items & server-side pricing
  IF p_items IS NULL
     OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one food item is required.';
  END IF;

  FOR v_item_id, v_quantity IN
    SELECT
      (item ->> 'id')::uuid,
      (item ->> 'quantity')::integer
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

  -- 5. Kitchen slot reservation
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

  -- 6. Insert counter order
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
    idempotency_key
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
    v_idem_key
  )
  RETURNING id, token_code
  INTO v_order_id, v_token_code;

  -- 7. Insert order items
  FOR v_item_id, v_quantity IN
    SELECT
      (item ->> 'id')::uuid,
      (item ->> 'quantity')::integer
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

  -- 8. Insert explicit counter payment record (no fake gateway claim)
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
    verified_at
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
    now(),
    CASE WHEN v_pay_status = 'paid' THEN now() ELSE NULL END
  )
  RETURNING id INTO v_payment_id;

  -- 9. Atomically allocate daily token sharing the cafe's exact Asia/Dhaka sequence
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
    'payment_method', v_method,
    'transaction_id', v_txid,
    'payment_status', v_pay_status,
    'status', CASE WHEN v_pay_status = 'paid' THEN 'confirmed' ELSE 'payment_pending' END,
    'verification_mode', CASE WHEN v_pay_status = 'paid' THEN 'manual_staff_counter' ELSE 'manual_pending_verification' END
  );
END;
$$;


/* ============================================================================
   6. PRE-ORDER RESCHEDULING & CANCELLATION (SLOT-SAFE, TOKEN-PRESERVING)
   ----------------------------------------------------------------------------
   - Rescheduling NEVER changes the issued display_token_code / token_issue_date.
   - Cancellation releases scheduled_start_at / estimated_ready_at immediately.
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.reschedule_student_preorder(
  p_order_id uuid,
  p_requested_pickup_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_order public.orders%ROWTYPE;
  v_prep_minutes integer;
  v_slot record;
  v_pickup_mode text;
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

  IF v_order.order_type = 'instant' THEN
    RAISE EXCEPTION 'Instant Buy orders cannot be rescheduled.';
  END IF;

  IF v_order.status NOT IN ('payment_pending', 'confirmed') THEN
    RAISE EXCEPTION 'Only pending or confirmed pre-orders can be rescheduled.';
  END IF;

  IF p_requested_pickup_at IS NOT NULL AND p_requested_pickup_at <= now() THEN
    RAISE EXCEPTION 'Requested pickup time must be in the future.';
  END IF;

  v_pickup_mode := CASE WHEN p_requested_pickup_at IS NOT NULL THEN 'fixed' ELSE 'flexible' END;
  v_prep_minutes := COALESCE(v_order.estimated_prep_minutes, 5);

  SELECT *
  INTO v_slot
  FROM public.find_kitchen_slot(
    v_order.cafe_id,
    v_prep_minutes,
    p_requested_pickup_at,
    v_order.id
  );

  IF v_pickup_mode = 'fixed' AND NOT COALESCE(v_slot.is_feasible, false) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SLOT_UNAVAILABLE',
      'message', 'Requested pickup time is unavailable because kitchen capacity is full.',
      'requested_pickup_at', p_requested_pickup_at,
      'next_available_slot_at', v_slot.next_available_slot_at
    );
  END IF;

  -- Note: token_code, display_token_code, token_issue_date, and token_sequence
  -- are intentionally preserved unchanged.
  UPDATE public.orders
  SET
    pickup_mode = v_pickup_mode,
    pickup_at = p_requested_pickup_at,
    scheduled_start_at = v_slot.scheduled_start_at,
    estimated_ready_at = v_slot.estimated_ready_at,
    updated_at = now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'display_token_code', v_order.display_token_code,
    'token_issue_date', v_order.token_issue_date,
    'pickup_mode', v_pickup_mode,
    'pickup_at', p_requested_pickup_at,
    'scheduled_start_at', v_slot.scheduled_start_at,
    'estimated_ready_at', v_slot.estimated_ready_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_student_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
BEGIN
  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND student_id = auth.uid()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_order.status = 'collected' THEN
    RAISE EXCEPTION 'Collected orders cannot be cancelled.';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'This order is already cancelled.';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE order_id = v_order.id
    AND payment_stage = 'advance'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_order.cancellation_deadline_at IS NOT NULL
     AND now() > v_order.cancellation_deadline_at THEN
    IF FOUND AND v_payment.status = 'paid' THEN
      UPDATE public.payments
      SET status = 'non_refundable'
      WHERE id = v_payment.id;
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'message', 'Cancellation window expired. Advance payment is non-refundable.'
    );
  END IF;

  -- Cancel order AND immediately release any reserved kitchen slot.
  UPDATE public.orders
  SET
    status = 'cancelled',
    cancelled_at = now(),
    scheduled_start_at = NULL,
    estimated_ready_at = NULL
  WHERE id = v_order.id;

  IF FOUND THEN
    IF v_payment.status = 'paid' THEN
      UPDATE public.payments
      SET status = 'refund_pending'
      WHERE id = v_payment.id;
    ELSIF v_payment.status = 'submitted' THEN
      UPDATE public.payments
      SET status = 'failed'
      WHERE id = v_payment.id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'message', 'Order cancelled successfully.'
  );
END;
$$;


/* ============================================================================
   7. PAYMENT SECURITY HARDENING — FIX ALL AUTO-CONFIRMATION PATHS
   ----------------------------------------------------------------------------
   CRITICAL:
   - Submitting a manual bKash/Nagad TrxID or online cash request NEVER sets
     payments.status = 'paid' or orders.status = 'confirmed'.
   - Every manual submission stays 'submitted' / 'payment_pending' until an
     authorized Shopkeeper (owner of that cafe) or Admin explicitly verifies it.
   - Never claims manual TrxIDs are gateway-verified.
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.submit_manual_payment(
  p_order_id uuid,
  p_payment_method text,
  p_transaction_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id uuid;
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
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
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

  -- Verify expected amount strictly server-side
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

  -- bKash / Nagad: manual TrxID submission -> PENDING VERIFICATION ONLY
  IF v_method IN ('bkash', 'nagad') THEN
    IF v_txid IS NULL OR char_length(v_txid) < 4 THEN
      RAISE EXCEPTION 'A valid transaction ID (at least 4 characters) is required.';
    END IF;

    -- Serialize concurrent submissions of the same transaction ID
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

    UPDATE public.payments
    SET
      payment_method = v_method::public.payment_method,
      transaction_id = v_txid,
      submitted_at = now(),
      verified_at = NULL,
      status = 'submitted',
      cashout_fee_amount = v_cashout_fee,
      charged_amount = v_charged_amount,
      updated_at = now()
    WHERE id = v_payment.id;

    -- Keep order in payment_pending until authorized Shopkeeper/Admin verifies.
    UPDATE public.orders
    SET
      status = 'payment_pending',
      order_type = CASE WHEN v_is_instant THEN 'instant' ELSE 'preorder' END,
      updated_at = now()
    WHERE id = p_order_id;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment.id,
      'payment_status', 'submitted',
      'order_status', 'payment_pending',
      'order_type', CASE WHEN v_is_instant THEN 'instant_buy' ELSE 'pre_order' END,
      'payment_method', v_method,
      'amount', v_expected_amount,
      'cashout_fee_percentage', v_fee_percentage,
      'cashout_fee_amount', v_cashout_fee,
      'charged_amount', v_charged_amount,
      'verification_mode', 'manual_pending_verification'
    );
  END IF;

  -- Cash (online Instant Buy ONLY): still pending Shopkeeper confirmation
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
      submitted_at = now(),
      verified_at = NULL,
      status = 'submitted',
      cashout_fee_amount = 0,
      charged_amount = v_expected_amount,
      updated_at = now()
    WHERE id = v_payment.id;

    UPDATE public.orders
    SET
      status = 'payment_pending',
      order_type = 'instant',
      cancellation_deadline_at = NULL,
      updated_at = now()
    WHERE id = p_order_id;

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment.id,
      'payment_status', 'submitted',
      'order_status', 'payment_pending',
      'order_type', 'instant_buy',
      'payment_method', 'cash',
      'amount', v_expected_amount,
      'cashout_fee_percentage', 0,
      'cashout_fee_amount', 0,
      'charged_amount', v_expected_amount,
      'verification_mode', 'manual_counter_cash_pending'
    );
  END IF;

  RAISE EXCEPTION 'Unsupported payment method.';
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_manual_order_payment(
  p_order_id uuid,
  p_order_type text,
  p_payment_method text,
  p_transaction_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm_type text;
  v_result jsonb;
BEGIN
  v_norm_type := lower(trim(COALESCE(p_order_type, '')));
  IF v_norm_type NOT IN ('preorder', 'instant') THEN
    RAISE EXCEPTION 'Invalid order type.';
  END IF;

  IF v_norm_type = 'instant' THEN
    PERFORM public.prepare_instant_order(p_order_id);
  END IF;

  -- Delegate strictly to hardened submit_manual_payment (never auto-confirms).
  v_result := public.submit_manual_payment(
    p_order_id,
    p_payment_method,
    p_transaction_id
  );

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_advance_payment(
  p_order_id uuid,
  p_payment_method public.payment_method,
  p_transaction_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Removes legacy AUTOMATIC DEMO CONFIRMATION completely.
  RETURN public.submit_manual_payment(
    p_order_id,
    p_payment_method::text,
    p_transaction_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_instant_cash_payment(
  p_target_order_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Removes legacy auto-paid / auto-confirmed overwrite completely.
  RETURN public.submit_manual_payment(
    p_target_order_id,
    'cash',
    NULL
  );
END;
$$;

-- Hardened staff verification RPC (Shopkeeper owning cafe or Admin only).
CREATE OR REPLACE FUNCTION public.verify_advance_payment(p_payment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_payment public.payments%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_advance_percent numeric;
  v_expected_amount numeric(10,2);
  v_is_instant boolean;
  v_deadline timestamptz;
  v_slot record;
  v_scheduled_start timestamptz;
  v_estimated_ready timestamptz;
  v_slot_adjusted boolean := false;
BEGIN
  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_role IS NULL OR v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'You are not allowed to verify payments.';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found.';
  END IF;

  IF v_payment.payment_stage <> 'advance' THEN
    RAISE EXCEPTION 'Only advance payments can be verified here.';
  END IF;

  IF v_payment.status <> 'submitted' THEN
    RAISE EXCEPTION 'This payment is not waiting for verification.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = v_payment.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Related order not found.';
  END IF;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to verify payments for this cafe.';
  END IF;

  IF v_order.status <> 'payment_pending' THEN
    RAISE EXCEPTION 'This order is not waiting for payment verification.';
  END IF;

  -- Verify payment method, amount, and transaction ID integrity
  IF v_payment.payment_method IS NULL
     OR v_payment.payment_method::text NOT IN ('bkash', 'nagad', 'cash') THEN
    RAISE EXCEPTION 'Payment method is missing or unsupported.';
  END IF;

  v_is_instant := COALESCE(v_order.order_type = 'instant', false)
    OR round(COALESCE(v_payment.amount, 0)::numeric, 2)
       >= round(COALESCE(v_order.total_amount, 0)::numeric, 2) - 0.01;

  SELECT COALESCE(advance_payment_percent, 50)
  INTO v_advance_percent
  FROM public.cafes
  WHERE id = v_order.cafe_id;

  v_expected_amount := CASE
    WHEN v_is_instant THEN round(v_order.total_amount::numeric, 2)
    ELSE round((v_order.total_amount * COALESCE(v_advance_percent, 50) / 100)::numeric, 2)
  END;

  IF abs(round(COALESCE(v_payment.amount, 0)::numeric, 2) - v_expected_amount) > 0.01 THEN
    RAISE EXCEPTION 'Payment amount does not match expected required payment.';
  END IF;

  IF v_payment.payment_method::text IN ('bkash', 'nagad') THEN
    IF NULLIF(trim(COALESCE(v_payment.transaction_id, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Transaction ID is missing for this digital payment.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('txid:' || lower(trim(v_payment.transaction_id))));

    IF EXISTS (
      SELECT 1
      FROM public.payments p
      WHERE lower(trim(COALESCE(p.transaction_id, ''))) = lower(trim(v_payment.transaction_id))
        AND p.id <> v_payment.id
        AND p.status = 'paid'
    ) THEN
      RAISE EXCEPTION 'Another verified payment already uses this transaction ID.';
    END IF;
  END IF;

  -- Re-check kitchen slot before confirming so we never delay an already-confirmed pickup.
  v_scheduled_start := v_order.scheduled_start_at;
  v_estimated_ready := v_order.estimated_ready_at;

  SELECT *
  INTO v_slot
  FROM public.find_kitchen_slot(
    v_order.cafe_id,
    COALESCE(v_order.estimated_prep_minutes, 5),
    CASE WHEN v_order.pickup_mode = 'fixed' THEN v_order.pickup_at ELSE NULL END,
    v_order.id
  );

  IF COALESCE(v_slot.is_feasible, false) AND v_slot.scheduled_start_at IS NOT NULL THEN
    v_scheduled_start := v_slot.scheduled_start_at;
    v_estimated_ready := v_slot.estimated_ready_at;
  ELSIF v_order.pickup_mode = 'fixed' THEN
    -- Preserve original confirmed commitments; move this newly confirmed order to
    -- the earliest non-conflicting alternative slot and surface it in response.
    SELECT *
    INTO v_slot
    FROM public.find_kitchen_slot(
      v_order.cafe_id,
      COALESCE(v_order.estimated_prep_minutes, 5),
      NULL,
      v_order.id
    );
    v_scheduled_start := v_slot.scheduled_start_at;
    v_estimated_ready := v_slot.estimated_ready_at;
    v_slot_adjusted := true;
  END IF;

  v_deadline := CASE
    WHEN v_is_instant THEN NULL
    ELSE now() + interval '5 minutes'
  END;

  UPDATE public.payments
  SET
    status = 'paid',
    verified_at = now(),
    updated_at = now()
  WHERE id = v_payment.id;

  UPDATE public.orders
  SET
    status = 'confirmed',
    cancellation_deadline_at = v_deadline,
    scheduled_start_at = v_scheduled_start,
    estimated_ready_at = v_estimated_ready,
    updated_at = now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', v_payment.id,
    'order_id', v_order.id,
    'display_token_code', v_order.display_token_code,
    'payment_status', 'paid',
    'order_status', 'confirmed',
    'scheduled_start_at', v_scheduled_start,
    'estimated_ready_at', v_estimated_ready,
    'slot_adjusted', v_slot_adjusted,
    'cancellation_deadline_at', v_deadline,
    'verification_mode', 'manual_staff_verified'
  );
END;
$$;

-- Staff payment rejection RPC (ready for Prompt 04 Shopkeeper UI).
CREATE OR REPLACE FUNCTION public.reject_advance_payment(
  p_payment_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_payment public.payments%ROWTYPE;
  v_order public.orders%ROWTYPE;
BEGIN
  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_role IS NULL OR v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'You are not allowed to reject payments.';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found.';
  END IF;

  IF v_payment.payment_stage <> 'advance' OR v_payment.status <> 'submitted' THEN
    RAISE EXCEPTION 'Only submitted advance payments can be rejected.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = v_payment.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Related order not found.';
  END IF;

  IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
    RAISE EXCEPTION 'You are not allowed to reject payments for this cafe.';
  END IF;

  UPDATE public.payments
  SET
    status = 'failed',
    refund_note = NULLIF(trim(COALESCE(p_reason, '')), ''),
    updated_at = now()
  WHERE id = v_payment.id;

  -- Order remains payment_pending so student can resubmit a valid TrxID or cancel.
  UPDATE public.orders
  SET
    status = 'payment_pending',
    cancellation_deadline_at = NULL,
    updated_at = now()
  WHERE id = v_order.id
    AND status = 'payment_pending';

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', v_payment.id,
    'order_id', v_order.id,
    'payment_status', 'failed',
    'order_status', 'payment_pending',
    'reason', NULLIF(trim(COALESCE(p_reason, '')), '')
  );
END;
$$;

-- Hardened remaining payment submission (adds duplicate TrxID lock + fee columns).
CREATE OR REPLACE FUNCTION public.submit_student_remaining_payment(
  p_order_id uuid,
  p_payment_method text,
  p_transaction_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
    COALESCE(v_order.total_amount, 0) - v_advance_paid - v_remaining_paid,
    0
  );

  IF v_remaining_amount <= 0 THEN
    RAISE EXCEPTION 'There is no remaining payment due for this order.';
  END IF;

  IF v_txid IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('txid:' || lower(v_txid)));

    IF EXISTS (
      SELECT 1
      FROM public.payments p
      WHERE lower(trim(COALESCE(p.transaction_id, ''))) = lower(v_txid)
        AND p.order_id <> p_order_id
        AND p.status IN ('submitted', 'paid')
    ) THEN
      RAISE EXCEPTION 'This transaction ID has already been used.';
    END IF;
  END IF;

  IF v_method = 'bkash' THEN
    v_fee_percentage := public.get_bkash_cashout_fee_percentage();
    v_fee := round(v_remaining_amount * v_fee_percentage / 100, 2);
  ELSE
    v_fee_percentage := 0;
    v_fee := 0;
  END IF;
  v_charged_amount := round(v_remaining_amount + v_fee, 2);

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
      RAISE EXCEPTION 'Remaining payment is already submitted and waiting for verification.';
    END IF;

    UPDATE public.payments
    SET
      amount = v_remaining_amount,
      cashout_fee_amount = v_fee,
      charged_amount = v_charged_amount,
      payment_method = v_method::public.payment_method,
      transaction_id = v_txid,
      status = 'submitted',
      submitted_at = now(),
      updated_at = now()
    WHERE id = v_existing_payment.id;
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
      now()
    );
  END IF;

  RETURN jsonb_build_object(
    'payment_stage', 'remaining',
    'payment_status', 'submitted',
    'amount', v_remaining_amount,
    'cashout_fee_percentage', v_fee_percentage,
    'cashout_fee_amount', v_fee,
    'charged_amount', v_charged_amount,
    'payment_method', v_method,
    'verification_mode', 'manual_pending_verification'
  );
END;
$$;


/* ============================================================================
   8. LIFECYCLE TIMESTAMP TRACKING (prep_started_at, ready_at, collected_at)
   ----------------------------------------------------------------------------
   Updates existing RPCs without changing their signatures or authorization.
   Uses approved Phase 34 column name: prep_started_at.
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.prepare_instant_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_is_instant boolean := false;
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

  IF v_role IN ('shopkeeper', 'admin') THEN
    IF v_role = 'shopkeeper' AND NOT public.current_user_owns_cafe(v_order.cafe_id) THEN
      RAISE EXCEPTION 'You are not allowed to prepare this order.';
    END IF;

    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be moved to preparing.';
    END IF;

    SELECT *
    INTO v_payment
    FROM public.payments
    WHERE order_id = v_order.id
      AND payment_stage = 'advance'
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND OR v_payment.status <> 'paid' THEN
      RAISE EXCEPTION 'The advance payment is not verified yet.';
    END IF;

    v_is_instant := COALESCE(v_order.order_type = 'instant', false)
      OR v_payment.amount >= v_order.total_amount - 0.01;

    IF NOT v_is_instant THEN
      IF v_order.cancellation_deadline_at IS NULL THEN
        RAISE EXCEPTION 'This order does not have a valid cancellation deadline.';
      END IF;
      IF now() < v_order.cancellation_deadline_at THEN
        RAISE EXCEPTION 'This order cannot be prepared before the 5-minute cancellation window ends.';
      END IF;
    END IF;

    UPDATE public.orders
    SET
      status = 'preparing',
      prep_started_at = COALESCE(prep_started_at, now()),
      updated_at = now()
    WHERE id = v_order.id;

    RETURN jsonb_build_object(
      'success', true,
      'order_id', v_order.id,
      'order_type', CASE WHEN v_is_instant THEN 'instant_buy' ELSE 'preorder' END,
      'status', 'preparing'
    );
  END IF;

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
      updated_at = now()
    WHERE id = v_payment.id;

    UPDATE public.orders
    SET
      order_type = 'instant',
      pickup_mode = 'flexible',
      pickup_at = NULL,
      payment_required_amount = round(v_order.total_amount, 2),
      cancellation_deadline_at = NULL,
      updated_at = now()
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
$$;

CREATE OR REPLACE FUNCTION public.update_shopkeeper_order_status(
  p_order_id uuid,
  p_new_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
BEGIN
  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_role IS NULL OR v_role NOT IN ('shopkeeper', 'admin') THEN
    RAISE EXCEPTION 'You are not allowed to update order status.';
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

  IF p_new_status = 'preparing' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be moved to preparing.';
    END IF;

    UPDATE public.orders
    SET
      status = 'preparing'::public.order_status,
      prep_started_at = COALESCE(prep_started_at, now()),
      updated_at = now()
    WHERE id = v_order.id;

  ELSIF p_new_status = 'ready' THEN
    IF v_order.status <> 'preparing' THEN
      RAISE EXCEPTION 'Only preparing orders can be moved to ready.';
    END IF;

    UPDATE public.orders
    SET
      status = 'ready'::public.order_status,
      ready_at = COALESCE(ready_at, now()),
      updated_at = now()
    WHERE id = v_order.id;

  ELSE
    RAISE EXCEPTION 'Invalid status transition.';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', p_new_status
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.collect_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_order public.orders%ROWTYPE;
  v_advance_paid numeric;
  v_remaining_paid numeric;
  v_remaining_due numeric;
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

  IF v_order.status <> 'ready' THEN
    RAISE EXCEPTION 'Only ready orders can be collected.';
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

  v_remaining_due := GREATEST(v_order.total_amount - v_advance_paid, 0);

  IF v_advance_paid <= 0 THEN
    RAISE EXCEPTION 'Advance payment is not paid.';
  END IF;

  IF v_remaining_paid < v_remaining_due THEN
    RAISE EXCEPTION 'Remaining payment has not been fully paid.';
  END IF;

  UPDATE public.orders
  SET
    status = 'collected',
    collected_at = COALESCE(collected_at, now()),
    updated_at = now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', 'collected'
  );
END;
$$;


/* ============================================================================
   9. POPULAR CAFES — SAFE PUBLIC AGGREGATE RPC (NO PII, NO RATINGS)
   ----------------------------------------------------------------------------
   Returns ONLY (cafe_id, completed_order_count) for active cafes using
   actual completed orders (status = 'collected').
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.get_popular_cafes_by_sales(
  p_limit integer DEFAULT 6
)
RETURNS TABLE (
  cafe_id uuid,
  completed_order_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    c.id AS cafe_id,
    COUNT(o.id)::bigint AS completed_order_count
  FROM public.cafes c
  JOIN public.orders o
    ON o.cafe_id = c.id
   AND o.status = 'collected'
  WHERE c.is_active = true
    AND c.status = 'active'
  GROUP BY c.id, c.name
  ORDER BY
    COUNT(o.id) DESC,
    c.name ASC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 6), 1), 50);
$$;


/* ============================================================================
   10. STRICT LEAST-PRIVILEGE PERMISSIONS
   ============================================================================ */

-- Internal helper functions: NO direct execution by PUBLIC, anon, or authenticated
REVOKE ALL ON FUNCTION public.compute_items_prep_minutes(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.find_kitchen_slot(uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.allocate_daily_order_token(uuid)
  FROM PUBLIC, anon, authenticated;

-- Trigger functions: NO direct execution
REVOKE ALL ON FUNCTION public.set_order_student_contact()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_frozen_student_order()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_payment_for_order()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_advance_payment_submission()
  FROM PUBLIC, anon, authenticated;

-- Authenticated-only order, scheduling & payment RPCs
REVOKE ALL ON FUNCTION public.create_pending_order(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_pending_order(uuid, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_pending_order_secure(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_pending_order_secure(uuid, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_student_order(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_student_order(uuid, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_online_order_scheduled(uuid, jsonb, text, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_online_order_scheduled(uuid, jsonb, text, timestamptz, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_shopkeeper_counter_order(uuid, jsonb, text, text, text, text, timestamptz, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shopkeeper_counter_order(uuid, jsonb, text, text, text, text, timestamptz, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reschedule_student_preorder(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_student_preorder(uuid, timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_student_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_student_order(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.prepare_instant_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_instant_order(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_manual_payment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_manual_payment(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_manual_order_payment(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_manual_order_payment(uuid, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_advance_payment(uuid, public.payment_method, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_advance_payment(uuid, public.payment_method, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_instant_cash_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_instant_cash_payment(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.verify_advance_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_advance_payment(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reject_advance_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_advance_payment(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_student_remaining_payment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_remaining_payment(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_shopkeeper_order_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shopkeeper_order_status(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.collect_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collect_order(uuid) TO authenticated, service_role;

-- Safe public aggregate RPC ONLY (no PII, no individual orders/payments)
REVOKE ALL ON FUNCTION public.get_popular_cafes_by_sales(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_popular_cafes_by_sales(integer)
  TO anon, authenticated, service_role;

COMMIT;
