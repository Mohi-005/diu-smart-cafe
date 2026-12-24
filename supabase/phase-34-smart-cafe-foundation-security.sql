/* ============================================================================
   DIU SMART CAFE — PHASE 34
   Database Foundation, Security Hardening & Daily Token System Foundation

   File:    supabase/phase-34-smart-cafe-foundation-security.sql
   Target:  Live Supabase project mpltgjwrxgsqiqpcahji (PostgreSQL 17.12)
   Status:  PREPARED LOCALLY — DO NOT RUN AUTOMATICALLY

   IMPORTANT DEPLOYMENT NOTES:
   1. This is a forward-only migration based on the verified live schema
      (NOT the stale local phase-32 / phase-33 SQL files).
   2. Deploy the companion change in app/api/admin/shops/route.ts
      (passing app_metadata: { role: "shopkeeper" } to auth.admin.createUser)
      BEFORE or AT THE SAME TIME as applying this migration so Admin shop
      creation continues to bypass student phone validation in
      handle_new_user_profile_v2().
   3. This migration does NOT alter:
        - submit_manual_payment
        - verify_advance_payment
        - prepare_instant_order
        - cancel_student_order
        - order status processing RPCs
        - refund processing RPCs
        - historical orders.token_code values
        - legacy phase-32 / phase-33 files
   4. Historical orders keep NULL in the new token/scheduling snapshot columns
      until future order-creation paths populate them.
   ============================================================================ */

BEGIN;

/* ============================================================================
   1. GLOBAL FOOD CATEGORIES FOUNDATION
   ----------------------------------------------------------------------------
   Five approved platform-wide categories with shared default group image paths.
   Cafe-specific menu_categories and menu_items.category_id are preserved.
   ============================================================================ */

CREATE TABLE IF NOT EXISTS public.global_food_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  name text NOT NULL,
  default_image_path text NOT NULL,
  display_order integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT global_food_categories_slug_key UNIQUE (slug),
  CONSTRAINT global_food_categories_name_key UNIQUE (name),
  CONSTRAINT global_food_categories_slug_format_check
    CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT global_food_categories_name_not_empty
    CHECK (length(trim(name)) > 0),
  CONSTRAINT global_food_categories_display_order_check
    CHECK (display_order >= 1),
  CONSTRAINT global_food_categories_default_image_path_check
    CHECK (default_image_path LIKE '/images/categories/%')
);

CREATE INDEX IF NOT EXISTS idx_global_food_categories_active_order
  ON public.global_food_categories (is_active, display_order);

DROP TRIGGER IF EXISTS global_food_categories_set_updated_at
  ON public.global_food_categories;

CREATE TRIGGER global_food_categories_set_updated_at
  BEFORE UPDATE ON public.global_food_categories
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.global_food_categories (
  slug,
  name,
  default_image_path,
  display_order,
  is_active
)
VALUES
  ('bangla-food', 'Bangla Food', '/images/categories/bangla-food.webp', 1, true),
  ('fast-food',   'Fast Food',   '/images/categories/fast-food.webp',   2, true),
  ('drinks',      'Drinks',      '/images/categories/drinks.webp',      3, true),
  ('dessert',     'Dessert',     '/images/categories/dessert.webp',     4, true),
  ('snacks',      'Snacks',      '/images/categories/snacks.webp',      5, true)
ON CONFLICT (slug) DO NOTHING;

ALTER TABLE public.global_food_categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active global food categories"
  ON public.global_food_categories;

CREATE POLICY "Public can view active global food categories"
  ON public.global_food_categories
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

REVOKE ALL PRIVILEGES ON TABLE public.global_food_categories
  FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.global_food_categories
  TO anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.global_food_categories
  TO service_role;


/* ============================================================================
   2. MENU ITEMS: GLOBAL CATEGORY LINK & DEFAULT PREPARATION TIME
   ----------------------------------------------------------------------------
   Preserves existing menu_items.category_id (shop-specific category).
   Adds nullable global_food_category_id and configurable preparation duration
   (default 5 minutes).
   ============================================================================ */

ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS global_food_category_id uuid
    REFERENCES public.global_food_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS preparation_minutes integer NOT NULL DEFAULT 5;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'menu_items_preparation_minutes_check'
      AND conrelid = 'public.menu_items'::regclass
  ) THEN
    ALTER TABLE public.menu_items
      ADD CONSTRAINT menu_items_preparation_minutes_check
      CHECK (preparation_minutes >= 1 AND preparation_minutes <= 180);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_menu_items_global_food_category
  ON public.menu_items (global_food_category_id)
  WHERE global_food_category_id IS NOT NULL;

-- Conservative backfill: map ONLY exact unambiguous category name/slug matches.
-- Unmatched items remain NULL and intact for shopkeepers to assign later.
UPDATE public.menu_items AS mi
SET global_food_category_id = gfc.id
FROM public.menu_categories AS mc
JOIN public.global_food_categories AS gfc
  ON lower(trim(mc.name)) IN (lower(gfc.name), gfc.slug)
WHERE mi.category_id = mc.id
  AND mi.global_food_category_id IS NULL;


/* ============================================================================
   3. CAFES: TOKEN PREFIX & KITCHEN PREPARATION CAPACITY FOUNDATION
   ----------------------------------------------------------------------------
   Every cafe receives a unique 3-letter uppercase English token prefix
   (namespace capacity: 26^3 = 17,576 prefixes: AAA..ZZZ).
   No cafe-specific prefixes (e.g. CCF/BFC) are hardcoded.
   ============================================================================ */

ALTER TABLE public.cafes
  ADD COLUMN IF NOT EXISTS token_prefix text,
  ADD COLUMN IF NOT EXISTS preparation_capacity integer NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'cafes_preparation_capacity_check'
      AND conrelid = 'public.cafes'::regclass
  ) THEN
    ALTER TABLE public.cafes
      ADD CONSTRAINT cafes_preparation_capacity_check
      CHECK (preparation_capacity >= 1 AND preparation_capacity <= 100);
  END IF;
END;
$$;

-- Internal deterministic prefix allocator (AAA..ZZZ), skipping existing values.
CREATE OR REPLACE FUNCTION public.generate_next_cafe_token_prefix()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_idx integer;
  v_candidate text;
  v_c1 integer;
  v_c2 integer;
  v_c3 integer;
BEGIN
  -- Serialize auto-prefix allocation inside the transaction to prevent races.
  PERFORM pg_advisory_xact_lock(hashtext('public.cafes.token_prefix'));

  FOR v_idx IN 0..17575 LOOP
    v_c1 := 65 + (v_idx / 676);
    v_c2 := 65 + ((v_idx / 26) % 26);
    v_c3 := 65 + (v_idx % 26);
    v_candidate := chr(v_c1) || chr(v_c2) || chr(v_c3);

    IF NOT EXISTS (
      SELECT 1
      FROM public.cafes c
      WHERE c.token_prefix = v_candidate
    ) THEN
      RETURN v_candidate;
    END IF;
  END LOOP;

  RAISE EXCEPTION
    'All 17,576 three-letter cafe token prefixes (AAA-ZZZ) are exhausted.';
END;
$$;

-- Validate and protect cafes.token_prefix on INSERT / UPDATE.
CREATE OR REPLACE FUNCTION public.assign_and_protect_cafe_token_prefix()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_normalized text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.token_prefix IS NULL OR trim(NEW.token_prefix) = '' THEN
      NEW.token_prefix := public.generate_next_cafe_token_prefix();
      RETURN NEW;
    END IF;

    v_normalized := upper(trim(NEW.token_prefix));

    IF v_normalized !~ '^[A-Z]{3}$' THEN
      RAISE EXCEPTION
        'Cafe token prefix must be exactly 3 uppercase English letters (A-Z).';
    END IF;

    NEW.token_prefix := v_normalized;
    RETURN NEW;
  END IF;

  -- UPDATE OF token_prefix
  v_normalized := upper(trim(coalesce(NEW.token_prefix, '')));

  IF v_normalized !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION
      'Cafe token prefix must be exactly 3 uppercase English letters (A-Z).';
  END IF;

  NEW.token_prefix := v_normalized;

  IF OLD.token_prefix IS NOT NULL
     AND NEW.token_prefix IS DISTINCT FROM OLD.token_prefix
     AND EXISTS (
       SELECT 1
       FROM public.orders o
       WHERE o.cafe_id = OLD.id
     )
     AND coalesce(current_setting('app.allow_cafe_prefix_change', true), '') <> 'on'
  THEN
    RAISE EXCEPTION
      'Cafe token prefix cannot be changed after orders exist without an approved admin procedure.';
  END IF;

  RETURN NEW;
END;
$$;

-- Deterministic backfill for existing cafes ordered by (created_at, id).
DO $$
DECLARE
  v_existing_count integer;
  v_cafe record;
BEGIN
  SELECT count(*) INTO v_existing_count FROM public.cafes;

  IF v_existing_count > 17576 THEN
    RAISE EXCEPTION
      'Cannot backfill cafe token prefixes: % cafes exceed the 17,576 prefix capacity.',
      v_existing_count;
  END IF;

  FOR v_cafe IN
    SELECT id
    FROM public.cafes
    WHERE token_prefix IS NULL OR trim(token_prefix) = ''
    ORDER BY created_at ASC, id ASC
  LOOP
    UPDATE public.cafes
    SET token_prefix = public.generate_next_cafe_token_prefix()
    WHERE id = v_cafe.id;
  END LOOP;
END;
$$;

-- Normalize any pre-existing non-null prefixes if re-run safely.
UPDATE public.cafes
SET token_prefix = upper(trim(token_prefix))
WHERE token_prefix IS NOT NULL
  AND token_prefix <> upper(trim(token_prefix));

ALTER TABLE public.cafes
  ALTER COLUMN token_prefix SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'cafes_token_prefix_format_check'
      AND conrelid = 'public.cafes'::regclass
  ) THEN
    ALTER TABLE public.cafes
      ADD CONSTRAINT cafes_token_prefix_format_check
      CHECK (token_prefix ~ '^[A-Z]{3}$');
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS cafes_token_prefix_unique_idx
  ON public.cafes (token_prefix);

DROP TRIGGER IF EXISTS trg_assign_and_protect_cafe_token_prefix
  ON public.cafes;

CREATE TRIGGER trg_assign_and_protect_cafe_token_prefix
  BEFORE INSERT OR UPDATE OF token_prefix ON public.cafes
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_and_protect_cafe_token_prefix();


/* ============================================================================
   4. DAILY CAFE-WISE TOKEN COUNTERS & ORDER TOKEN SNAPSHOTS
   ----------------------------------------------------------------------------
   Token serials are issued per (cafe_id, order_creation_date in Asia/Dhaka),
   NOT pickup date. Existing orders.token_code and its UNIQUE constraint stay
   completely untouched.
   ============================================================================ */

CREATE TABLE IF NOT EXISTS public.cafe_daily_token_counters (
  cafe_id uuid NOT NULL REFERENCES public.cafes(id) ON DELETE CASCADE,
  token_issue_date date NOT NULL,
  last_sequence integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cafe_daily_token_counters_pkey PRIMARY KEY (cafe_id, token_issue_date),
  CONSTRAINT cafe_daily_token_counters_last_sequence_check CHECK (last_sequence >= 0)
);

ALTER TABLE public.cafe_daily_token_counters ENABLE ROW LEVEL SECURITY;

-- No policies for anon or authenticated: internal counter table only.
REVOKE ALL PRIVILEGES ON TABLE public.cafe_daily_token_counters
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cafe_daily_token_counters
  TO service_role;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS display_token_code text,
  ADD COLUMN IF NOT EXISTS token_prefix_snapshot text,
  ADD COLUMN IF NOT EXISTS token_issue_date date,
  ADD COLUMN IF NOT EXISTS token_sequence integer,
  ADD COLUMN IF NOT EXISTS order_source text NOT NULL DEFAULT 'student_online',
  ADD COLUMN IF NOT EXISTS order_type text,
  ADD COLUMN IF NOT EXISTS pickup_at timestamptz,
  ADD COLUMN IF NOT EXISTS estimated_ready_at timestamptz,
  ADD COLUMN IF NOT EXISTS prep_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS ready_at timestamptz,
  ADD COLUMN IF NOT EXISTS collected_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_token_prefix_snapshot_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_token_prefix_snapshot_check
      CHECK (token_prefix_snapshot IS NULL OR token_prefix_snapshot ~ '^[A-Z]{3}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_token_sequence_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_token_sequence_check
      CHECK (token_sequence IS NULL OR token_sequence >= 1);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_token_snapshot_all_or_none_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_token_snapshot_all_or_none_check
      CHECK (
        (
          display_token_code IS NULL
          AND token_prefix_snapshot IS NULL
          AND token_issue_date IS NULL
          AND token_sequence IS NULL
        )
        OR (
          display_token_code IS NOT NULL
          AND token_prefix_snapshot IS NOT NULL
          AND token_issue_date IS NOT NULL
          AND token_sequence IS NOT NULL
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_order_source_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_order_source_check
      CHECK (order_source IN ('student_online', 'shopkeeper_counter'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_order_type_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_order_type_check
      CHECK (order_type IS NULL OR order_type IN ('instant', 'preorder'));
  END IF;
END;
$$;

-- Enforce uniqueness per cafe/day and per prefix-snapshot/day for issued tokens.
CREATE UNIQUE INDEX IF NOT EXISTS orders_cafe_issue_date_seq_unique_idx
  ON public.orders (cafe_id, token_issue_date, token_sequence)
  WHERE token_issue_date IS NOT NULL AND token_sequence IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS orders_prefix_issue_date_seq_unique_idx
  ON public.orders (token_prefix_snapshot, token_issue_date, token_sequence)
  WHERE token_prefix_snapshot IS NOT NULL
    AND token_issue_date IS NOT NULL
    AND token_sequence IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS orders_display_token_issue_date_unique_idx
  ON public.orders (display_token_code, token_issue_date)
  WHERE display_token_code IS NOT NULL AND token_issue_date IS NOT NULL;

-- Supporting indexes for upcoming queue & scheduling logic (Prompt 03).
CREATE INDEX IF NOT EXISTS idx_orders_cafe_pickup_at
  ON public.orders (cafe_id, pickup_at)
  WHERE pickup_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_cafe_estimated_ready_at
  ON public.orders (cafe_id, estimated_ready_at)
  WHERE estimated_ready_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_cafe_source_type
  ON public.orders (cafe_id, order_source, order_type);

-- Internal atomic daily token allocator.
-- Revoked from PUBLIC, anon, and authenticated; callable ONLY by trusted
-- internal order-creation RPCs in later phases.
CREATE OR REPLACE FUNCTION public.allocate_daily_order_token(
  p_order_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_prefix text;
  v_issue_date date;
  v_sequence integer;
  v_display_token text;
BEGIN
  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'Order ID is required to allocate a daily token.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  -- Idempotency: return existing daily token if already allocated.
  IF v_order.display_token_code IS NOT NULL THEN
    RETURN v_order.display_token_code;
  END IF;

  SELECT c.token_prefix
  INTO v_prefix
  FROM public.cafes c
  WHERE c.id = v_order.cafe_id;

  IF v_prefix IS NULL OR v_prefix !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'Cafe does not have a valid 3-letter token prefix.';
  END IF;

  -- Always derive token issue date from order creation timestamp in Asia/Dhaka,
  -- NOT from pickup_at and NOT from the PostgreSQL server's local timezone.
  v_issue_date := (v_order.created_at AT TIME ZONE 'Asia/Dhaka')::date;

  -- Concurrency-safe atomic per-(cafe, day) sequence increment.
  INSERT INTO public.cafe_daily_token_counters (
    cafe_id,
    token_issue_date,
    last_sequence,
    updated_at
  )
  VALUES (
    v_order.cafe_id,
    v_issue_date,
    1,
    now()
  )
  ON CONFLICT (cafe_id, token_issue_date)
  DO UPDATE SET
    last_sequence = public.cafe_daily_token_counters.last_sequence + 1,
    updated_at = now()
  RETURNING last_sequence
  INTO v_sequence;

  -- Zero-pad 001..999; expand naturally for 1000+ orders in a single day.
  v_display_token :=
    v_prefix || '-' ||
    CASE
      WHEN v_sequence < 1000 THEN lpad(v_sequence::text, 3, '0')
      ELSE v_sequence::text
    END;

  UPDATE public.orders
  SET
    display_token_code = v_display_token,
    token_prefix_snapshot = v_prefix,
    token_issue_date = v_issue_date,
    token_sequence = v_sequence
  WHERE id = v_order.id;

  RETURN v_display_token;
END;
$$;


/* ============================================================================
   5. STUDENT FAVOURITE CAFES FOUNDATION
   ----------------------------------------------------------------------------
   Allows each student to favourite multiple cafes and prevents duplicates.
   UI will be built in Prompt 02.
   ============================================================================ */

CREATE TABLE IF NOT EXISTS public.student_favorite_cafes (
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  cafe_id uuid NOT NULL REFERENCES public.cafes(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT student_favorite_cafes_pkey PRIMARY KEY (student_id, cafe_id)
);

CREATE INDEX IF NOT EXISTS idx_student_favorite_cafes_cafe_id
  ON public.student_favorite_cafes (cafe_id);

ALTER TABLE public.student_favorite_cafes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students can view their own favorite cafes"
  ON public.student_favorite_cafes;

CREATE POLICY "Students can view their own favorite cafes"
  ON public.student_favorite_cafes
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid());

DROP POLICY IF EXISTS "Students can add their own favorite cafes"
  ON public.student_favorite_cafes;

CREATE POLICY "Students can add their own favorite cafes"
  ON public.student_favorite_cafes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role = 'student'::public.user_role
    )
  );

DROP POLICY IF EXISTS "Students can remove their own favorite cafes"
  ON public.student_favorite_cafes;

CREATE POLICY "Students can remove their own favorite cafes"
  ON public.student_favorite_cafes
  FOR DELETE
  TO authenticated
  USING (student_id = auth.uid());

REVOKE ALL PRIVILEGES ON TABLE public.student_favorite_cafes
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, DELETE ON TABLE public.student_favorite_cafes
  TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_favorite_cafes
  TO service_role;


/* ============================================================================
   6. CRITICAL SECURITY HARDENING: REGISTRATION ROLE ESCALATION FIX
   ----------------------------------------------------------------------------
   Hardens handle_new_user_profile_v2() so NEW.raw_user_meta_data ->> 'role'
   is NEVER trusted. Public signups ALWAYS receive role = 'student'.
   Server-side Service Role provisioning (app/api/admin/shops/route.ts)
   sets raw_app_meta_data ->> 'role' = 'shopkeeper', which public clients
   cannot write. 'admin' can NEVER be granted through this signup trigger.
   Existing profile roles remain protected by ON CONFLICT ... role = profiles.role.
   ============================================================================ */

CREATE OR REPLACE FUNCTION public.handle_new_user_profile_v2()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_app_role_text text;
  v_username text;
  v_full_name text;
  v_phone text;
BEGIN
  /* -------------------------------------------------------
     ROLE (HARDENED)
     Never trust NEW.raw_user_meta_data ->> 'role'.
     Only server-side app_metadata (writable exclusively via
     Service Role auth.admin.createUser) may provision 'shopkeeper'.
     All public signups ALWAYS become 'student'.
  ------------------------------------------------------- */
  v_app_role_text := lower(trim(coalesce(NEW.raw_app_meta_data ->> 'role', '')));

  IF v_app_role_text = 'shopkeeper' THEN
    v_role := 'shopkeeper'::public.user_role;
  ELSE
    v_role := 'student'::public.user_role;
  END IF;

  /* -------------------------------------------------------
     USERNAME
  ------------------------------------------------------- */
  v_username := nullif(trim(coalesce(NEW.raw_user_meta_data ->> 'username', '')), '');

  /* -------------------------------------------------------
     FULL NAME
  ------------------------------------------------------- */
  v_full_name := nullif(trim(coalesce(NEW.raw_user_meta_data ->> 'full_name', '')), '');

  /* -------------------------------------------------------
     PHONE
  ------------------------------------------------------- */
  v_phone := nullif(
    regexp_replace(coalesce(NEW.raw_user_meta_data ->> 'phone_number', ''), '[^0-9]', '', 'g'),
    ''
  );

  /* -------------------------------------------------------
     USERNAME VALIDATION
  ------------------------------------------------------- */
  IF v_username IS NOT NULL AND char_length(v_username) < 3 THEN
    RAISE EXCEPTION 'Username must contain at least 3 characters.';
  END IF;

  IF v_username IS NOT NULL AND char_length(v_username) > 30 THEN
    RAISE EXCEPTION 'Username must contain at most 30 characters.';
  END IF;

  IF v_username IS NOT NULL AND v_username !~ '^[A-Za-z0-9_.-]+$' THEN
    RAISE EXCEPTION 'Username may contain only letters, numbers, dot, underscore and hyphen.';
  END IF;

  /* -------------------------------------------------------
     STUDENT PHONE VALIDATION
  ------------------------------------------------------- */
  IF v_role = 'student'::public.user_role
     AND (v_phone IS NULL OR v_phone !~ '^01[3-9][0-9]{8}$') THEN
    RAISE EXCEPTION 'A valid Bangladesh student phone number is required.';
  END IF;

  /* -------------------------------------------------------
     CREATE / UPDATE PROFILE
     Preserve existing role on conflict (never demote admins).
  ------------------------------------------------------- */
  INSERT INTO public.profiles (
    id,
    full_name,
    role,
    username,
    phone_number,
    is_frozen
  )
  VALUES (
    NEW.id,
    v_full_name,
    v_role,
    v_username,
    v_phone,
    false
  )
  ON CONFLICT (id) DO UPDATE
  SET
    full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
    username = COALESCE(EXCLUDED.username, public.profiles.username),
    phone_number = COALESCE(EXCLUDED.phone_number, public.profiles.phone_number),
    role = public.profiles.role;

  RETURN NEW;
END;
$$;


/* ============================================================================
   7. SECURITY HARDENING: REFUND HISTORY TABLE PRIVILEGES
   ----------------------------------------------------------------------------
   Removes excessive direct grants (including TRUNCATE/DELETE/INSERT/UPDATE/
   SELECT/TRIGGER/REFERENCES) from PUBLIC, anon, and authenticated.
   RLS stays enabled with no broad policies.
   Existing SECURITY DEFINER RPCs (process_refund_advance_payment,
   refund_advance_payment, get_student_refund_history, log_completed_refund)
   and service_role (send-refund-email Edge Function) continue working.
   ============================================================================ */

ALTER TABLE public.refund_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.refund_history
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.refund_history
  TO service_role;


/* ============================================================================
   8. FUNCTION PERMISSION HARDENING (LEAST PRIVILEGE)
   ----------------------------------------------------------------------------
   Signatures verified directly from live pg_proc on mpltgjwrxgsqiqpcahji.
   - Public functions KEPT executable by anon + authenticated:
       check_username_available(text)
       get_menu_item_rating_summary()
       get_today_recommendation()
   - Trigger & internal helpers REVOKED from PUBLIC, anon, authenticated.
   - Admin, shopkeeper & payment RPCs REVOKED from PUBLIC & anon;
     authenticated KEPT where existing app/RLS flows require it.
   ============================================================================ */

-- 8A. New internal token functions (trusted internal callers only)
REVOKE ALL ON FUNCTION public.generate_next_cafe_token_prefix()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assign_and_protect_cafe_token_prefix()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.allocate_daily_order_token(uuid)
  FROM PUBLIC, anon, authenticated;

-- 8B. Existing trigger functions & unused legacy auth trigger function
REVOKE ALL ON FUNCTION public.clear_instant_order_deadline()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_payment_for_order()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_shopkeeper_cafe_ownership()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_shopkeeper_menu_category_ownership()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_shopkeeper_menu_item_ownership()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_shopkeeper_order_ownership()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_shopkeeper_payment_ownership()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.force_global_bkash_fee()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_user()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.log_completed_refund()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_profile_security_fields()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_order_student_contact()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_updated_at()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_cafe_status_fields()
  FROM PUBLIC, anon, authenticated;

-- 8C. Authenticated-only Admin, Shopkeeper, Payment & RLS helper functions
--     (Revoke PUBLIC & anon; explicitly keep authenticated + service_role)
REVOKE ALL ON FUNCTION public.admin_create_cafe(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_cafe(text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_delete_student(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_student(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_get_cafes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_cafes() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_set_cafe_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_cafe_active(uuid, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_set_student_frozen(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_student_frozen(uuid, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_update_cafe(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_cafe(uuid, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_stats() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_menu_item(uuid, text, text, text, numeric, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_menu_item(uuid, text, text, text, numeric, text, numeric) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_menu_item(uuid, uuid, text, text, text, numeric, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_menu_item(uuid, uuid, text, text, text, numeric, text, numeric) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_manual_payment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_manual_payment(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_manual_order_payment(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_manual_order_payment(uuid, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.verify_advance_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_advance_payment(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_pending_advance_payments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pending_advance_payments() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_pending_refund_payments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pending_refund_payments() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_shopkeeper_orders() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shopkeeper_orders() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_shopkeeper_refund_history() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shopkeeper_refund_history() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_bkash_cashout_fee_percentage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_bkash_cashout_fee_percentage() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_cafe_staff(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_cafe_staff(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_order_owner(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_order_owner(uuid) TO authenticated, service_role;

-- 8D. Intentionally public functions (explicitly preserved for anon + authenticated)
REVOKE ALL ON FUNCTION public.check_username_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_username_available(text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_menu_item_rating_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_menu_item_rating_summary() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_today_recommendation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_today_recommendation() TO anon, authenticated, service_role;

COMMIT;
