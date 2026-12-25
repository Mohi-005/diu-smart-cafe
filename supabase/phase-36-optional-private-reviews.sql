-- ============================================================================
-- DIU SMART CAFE — PHASE 36: OPTIONAL REVIEWS, PRIVATE ADMIN-ONLY COMMENTS &
-- AUTHENTIC AVERAGE FOOD RATINGS
-- ============================================================================
-- Forward-only migration built from the verified live food_ratings baseline.
--
-- Goals:
--   1. Preserve ALL existing food_ratings rows and migrate existing non-empty
--      written comments into private table public.food_review_comments.
--   2. Prevent public, Student, or Shopkeeper access to written review comments
--      via table separation + revoked privileges + Admin-only RLS + Admin RPCs.
--   3. Keep numerical 1-5 star ratings publicly aggregatable ONLY via safe
--      column grants (no review, no student_id) and get_menu_item_rating_summary().
--   4. Support optional reviews with persistent skip tracking
--      (public.student_skipped_reviews) so skipping never blocks orders/nav.
--   5. Strictly prevent duplicate reviews for the same (order_id, menu_item_id).
--
-- Safe to run multiple times (idempotent DDL/DML guards).
-- Do NOT drop existing tables or delete existing accounts/orders/ratings.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PRIVATE COMMENTS TABLE (Admin-only read; written strictly via RPC)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.food_review_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  food_rating_id uuid NOT NULL UNIQUE REFERENCES public.food_ratings(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id uuid NOT NULL REFERENCES public.menu_items(id) ON DELETE CASCADE,
  cafe_id uuid NOT NULL REFERENCES public.cafes(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  comment text NOT NULL CHECK (char_length(trim(comment)) > 0 AND char_length(comment) <= 1000),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS food_review_comments_cafe_created_idx
  ON public.food_review_comments (cafe_id, created_at DESC);

CREATE INDEX IF NOT EXISTS food_review_comments_student_idx
  ON public.food_review_comments (student_id);

CREATE INDEX IF NOT EXISTS food_review_comments_order_item_idx
  ON public.food_review_comments (order_id, menu_item_id);

-- ----------------------------------------------------------------------------
-- 2. MIGRATE ALL EXISTING WRITTEN COMMENTS FROM food_ratings.review
-- ----------------------------------------------------------------------------
INSERT INTO public.food_review_comments (
  food_rating_id,
  order_id,
  menu_item_id,
  cafe_id,
  student_id,
  comment,
  created_at,
  updated_at
)
SELECT
  fr.id,
  fr.order_id,
  fr.menu_item_id,
  fr.cafe_id,
  fr.student_id,
  left(trim(fr.review), 1000),
  fr.created_at,
  fr.updated_at
FROM public.food_ratings fr
WHERE fr.review IS NOT NULL
  AND trim(fr.review) <> ''
ON CONFLICT (food_rating_id) DO NOTHING;

-- Clear migrated text from public-facing food_ratings table so comments live
-- exclusively in public.food_review_comments (zero data lost).
UPDATE public.food_ratings
SET review = NULL
WHERE review IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. LOCK DOWN public.food_review_comments (Admin-only via RLS + server API)
-- ----------------------------------------------------------------------------
ALTER TABLE public.food_review_comments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view private review comments" ON public.food_review_comments;
CREATE POLICY "Admins can view private review comments"
  ON public.food_review_comments
  AS PERMISSIVE
  FOR SELECT
  TO authenticated
  USING (public.current_user_is_admin());

-- Direct table access denied to PUBLIC, anon, and authenticated (Students,
-- Shopkeepers, and anonymous users cannot read or write comments directly).
-- Service role retains full access for server-side Admin API route checks.
REVOKE ALL ON TABLE public.food_review_comments FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.food_review_comments TO service_role;

-- ----------------------------------------------------------------------------
-- 4. LOCK DOWN public.food_ratings COLUMN GRANTS (ratings only, no review/student_id)
-- ----------------------------------------------------------------------------
ALTER TABLE public.food_ratings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.food_ratings FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, order_id, menu_item_id, cafe_id, rating, created_at, updated_at)
  ON TABLE public.food_ratings TO anon, authenticated;
GRANT ALL ON TABLE public.food_ratings TO service_role;

-- Keep public SELECT policy for safe numerical rating aggregation (column grant
-- blocks selecting review or student_id even directly via PostgREST).
DROP POLICY IF EXISTS food_ratings_select_public ON public.food_ratings;
CREATE POLICY food_ratings_select_public
  ON public.food_ratings
  AS PERMISSIVE
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- Ensure index exists on cafe_id for fast cafe rating aggregation
CREATE INDEX IF NOT EXISTS food_ratings_cafe_id_idx
  ON public.food_ratings (cafe_id);

-- ----------------------------------------------------------------------------
-- 5. OPTIONAL REVIEW SKIP TRACKING TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_skipped_reviews (
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  skipped_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, order_id)
);

CREATE INDEX IF NOT EXISTS student_skipped_reviews_order_idx
  ON public.student_skipped_reviews (order_id);

ALTER TABLE public.student_skipped_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students can view their own skipped reviews" ON public.student_skipped_reviews;
CREATE POLICY "Students can view their own skipped reviews"
  ON public.student_skipped_reviews
  AS PERMISSIVE
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid());

DROP POLICY IF EXISTS "Students can insert their own skipped reviews" ON public.student_skipped_reviews;
CREATE POLICY "Students can insert their own skipped reviews"
  ON public.student_skipped_reviews
  AS PERMISSIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (student_id = auth.uid());

REVOKE ALL ON TABLE public.student_skipped_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.student_skipped_reviews TO authenticated;
GRANT ALL ON TABLE public.student_skipped_reviews TO service_role;

-- ----------------------------------------------------------------------------
-- 6. AUTHENTIC PUBLIC FOOD RATING SUMMARY RPC (NO COMMENTS, EXACT SUM/COUNT)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_menu_item_rating_summary()
RETURNS TABLE(
  menu_item_id uuid,
  average_rating numeric,
  rating_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    fr.menu_item_id,
    round((sum(fr.rating)::numeric / count(*)::numeric), 1) AS average_rating,
    count(*)::bigint AS rating_count
  FROM public.food_ratings fr
  WHERE fr.rating BETWEEN 1 AND 5
  GROUP BY fr.menu_item_id;
$function$;

REVOKE ALL ON FUNCTION public.get_menu_item_rating_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_menu_item_rating_summary() TO anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. STUDENT PENDING & ORDER RATING RPCs (NO COMMENTS, RESPECTS SKIPPED ORDERS)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_student_pending_rating_items();
CREATE FUNCTION public.get_student_pending_rating_items()
RETURNS TABLE(
  order_id uuid,
  token_code text,
  menu_item_id uuid,
  food_name text,
  rating integer,
  order_created_at timestamp with time zone
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    o.id AS order_id,
    COALESCE(o.display_token_code, o.token_code) AS token_code,
    mi.id AS menu_item_id,
    mi.name AS food_name,
    fr.rating,
    o.created_at AS order_created_at
  FROM public.orders o
  JOIN public.profiles student_profile
    ON student_profile.id = o.student_id
   AND student_profile.role = 'student'
  JOIN public.order_items oi
    ON oi.order_id = o.id
  JOIN public.menu_items mi
    ON mi.id = oi.menu_item_id
  LEFT JOIN public.food_ratings fr
    ON fr.order_id = oi.order_id
   AND fr.menu_item_id = oi.menu_item_id
   AND fr.student_id = o.student_id
  LEFT JOIN public.student_skipped_reviews ssr
    ON ssr.order_id = o.id
   AND ssr.student_id = o.student_id
  WHERE o.student_id = auth.uid()
    AND o.status = 'collected'
    AND fr.id IS NULL
    AND ssr.order_id IS NULL
  ORDER BY o.created_at DESC, mi.name ASC;
$function$;

REVOKE ALL ON FUNCTION public.get_student_pending_rating_items() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_pending_rating_items() TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_student_order_rating_items(uuid);
CREATE FUNCTION public.get_student_order_rating_items(p_order_id uuid)
RETURNS TABLE(
  menu_item_id uuid,
  food_name text,
  rating integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    mi.id AS menu_item_id,
    mi.name AS food_name,
    fr.rating
  FROM public.order_items oi
  JOIN public.menu_items mi ON mi.id = oi.menu_item_id
  LEFT JOIN public.food_ratings fr
    ON fr.order_id = oi.order_id
   AND fr.menu_item_id = oi.menu_item_id
   AND fr.student_id = auth.uid()
  JOIN public.orders o ON o.id = oi.order_id
  WHERE oi.order_id = p_order_id
    AND o.student_id = auth.uid()
    AND o.status = 'collected'
  ORDER BY mi.name ASC;
$function$;

REVOKE ALL ON FUNCTION public.get_student_order_rating_items(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_order_rating_items(uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8. SKIP OPTIONAL REVIEW RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.skip_order_review(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_order public.orders%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'Order ID is required.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND student_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or does not belong to you.';
  END IF;

  IF v_order.status <> 'collected' THEN
    RAISE EXCEPTION 'Reviews can only be skipped for collected orders.';
  END IF;

  INSERT INTO public.student_skipped_reviews (student_id, order_id)
  VALUES (v_user_id, p_order_id)
  ON CONFLICT (student_id, order_id) DO NOTHING;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'skipped', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.skip_order_review(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.skip_order_review(uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. SUBMIT FOOD RATING (NO DUPLICATES, OPTIONAL PRIVATE COMMENT)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_food_rating(
  p_order_id uuid,
  p_menu_item_id uuid,
  p_rating integer,
  p_review text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_order public.orders%ROWTYPE;
  v_cafe_id uuid;
  v_rating_id uuid;
  v_clean_comment text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN
    RAISE EXCEPTION 'Rating must be between 1 and 5.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND student_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or does not belong to you.';
  END IF;

  IF v_order.status <> 'collected' THEN
    RAISE EXCEPTION 'You can rate food only after the order is collected.';
  END IF;

  SELECT mi.cafe_id INTO v_cafe_id
  FROM public.menu_items mi
  JOIN public.order_items oi ON oi.menu_item_id = mi.id
  WHERE oi.order_id = p_order_id
    AND mi.id = p_menu_item_id
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This food item is not part of the selected order.';
  END IF;

  -- Strictly prevent duplicate reviews for the same order item.
  IF EXISTS (
    SELECT 1
    FROM public.food_ratings fr
    WHERE fr.order_id = p_order_id
      AND fr.menu_item_id = p_menu_item_id
  ) THEN
    RAISE EXCEPTION 'You have already reviewed this food item for this order.';
  END IF;

  v_clean_comment := NULLIF(trim(coalesce(p_review, '')), '');
  IF v_clean_comment IS NOT NULL AND char_length(v_clean_comment) > 1000 THEN
    RAISE EXCEPTION 'Review comment must be 1000 characters or fewer.';
  END IF;

  INSERT INTO public.food_ratings (
    order_id,
    menu_item_id,
    student_id,
    cafe_id,
    rating,
    review
  )
  VALUES (
    p_order_id,
    p_menu_item_id,
    v_user_id,
    v_cafe_id,
    p_rating,
    NULL
  )
  RETURNING id INTO v_rating_id;

  IF v_clean_comment IS NOT NULL THEN
    INSERT INTO public.food_review_comments (
      food_rating_id,
      order_id,
      menu_item_id,
      cafe_id,
      student_id,
      comment
    )
    VALUES (
      v_rating_id,
      p_order_id,
      p_menu_item_id,
      v_cafe_id,
      v_user_id,
      v_clean_comment
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'menu_item_id', p_menu_item_id,
    'rating', p_rating,
    'comment_saved', v_clean_comment IS NOT NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_food_rating(uuid, uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_food_rating(uuid, uuid, integer, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 10. ADMIN-ONLY REVIEW COMMENT RPCs (BLOCKED FOR STUDENTS, SHOPKEEPERS, ANON)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_cafe_review_counts()
RETURNS TABLE(
  cafe_id uuid,
  cafe_name text,
  logo_url text,
  status text,
  comment_count bigint,
  rating_count bigint,
  average_rating numeric,
  latest_comment_at timestamp with time zone
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.current_user_is_admin() THEN
    RAISE EXCEPTION 'Only admins can view review comments.';
  END IF;

  RETURN QUERY
  SELECT
    c.id AS cafe_id,
    c.name AS cafe_name,
    c.logo_url,
    c.status,
    COALESCE((
      SELECT count(*)::bigint
      FROM public.food_review_comments frc
      WHERE frc.cafe_id = c.id
    ), 0) AS comment_count,
    COALESCE((
      SELECT count(*)::bigint
      FROM public.food_ratings fr
      WHERE fr.cafe_id = c.id AND fr.rating BETWEEN 1 AND 5
    ), 0) AS rating_count,
    (
      SELECT round((sum(fr.rating)::numeric / count(*)::numeric), 1)
      FROM public.food_ratings fr
      WHERE fr.cafe_id = c.id AND fr.rating BETWEEN 1 AND 5
    ) AS average_rating,
    (
      SELECT max(frc.created_at)
      FROM public.food_review_comments frc
      WHERE frc.cafe_id = c.id
    ) AS latest_comment_at
  FROM public.cafes c
  ORDER BY latest_comment_at DESC NULLS LAST, c.name ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_admin_cafe_review_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_cafe_review_counts() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_admin_cafe_comments(p_cafe_id uuid)
RETURNS TABLE(
  comment_id uuid,
  food_rating_id uuid,
  cafe_id uuid,
  cafe_name text,
  order_id uuid,
  token_code text,
  menu_item_id uuid,
  food_name text,
  rating integer,
  comment text,
  student_id uuid,
  student_nickname text,
  student_email text,
  created_at timestamp with time zone
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.current_user_is_admin() THEN
    RAISE EXCEPTION 'Only admins can view review comments.';
  END IF;

  RETURN QUERY
  SELECT
    frc.id AS comment_id,
    frc.food_rating_id,
    frc.cafe_id,
    c.name AS cafe_name,
    frc.order_id,
    COALESCE(o.display_token_code, o.token_code) AS token_code,
    frc.menu_item_id,
    mi.name AS food_name,
    fr.rating,
    frc.comment,
    frc.student_id,
    COALESCE(
      NULLIF(trim(p.username), ''),
      NULLIF(trim(p.full_name), ''),
      split_part(COALESCE(u.email, ''), '@', 1),
      'Student'
    ) AS student_nickname,
    COALESCE(u.email, '')::text AS student_email,
    frc.created_at
  FROM public.food_review_comments frc
  JOIN public.food_ratings fr ON fr.id = frc.food_rating_id
  JOIN public.cafes c ON c.id = frc.cafe_id
  JOIN public.orders o ON o.id = frc.order_id
  JOIN public.menu_items mi ON mi.id = frc.menu_item_id
  LEFT JOIN public.profiles p ON p.id = frc.student_id
  LEFT JOIN auth.users u ON u.id = frc.student_id
  WHERE frc.cafe_id = p_cafe_id
  ORDER BY frc.created_at DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_admin_cafe_comments(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_cafe_comments(uuid) TO authenticated, service_role;

-- END OF PHASE 36
