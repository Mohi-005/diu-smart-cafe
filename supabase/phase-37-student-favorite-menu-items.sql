/* ============================================================================
   PHASE 37: STUDENT FAVORITE MENU ITEMS
   ----------------------------------------------------------------------------
   Additive migration introducing per-student food item favorites.
   Mirrors the verified Phase 34 `public.student_favorite_cafes` schema,
   indexes, RLS policies, and privilege grants.

   IMPORTANT:
   - Local migration file ONLY. Do NOT apply without explicit approval.
   - Does NOT modify `public.student_favorite_cafes` or any existing table.
   - Only authenticated Students may read, insert, or delete their own rows.
   - No UPDATE policy or privilege is granted (ownership cannot be mutated).
   - Shopkeepers and Admins are NOT granted Student Favorite operations.
   ============================================================================ */

CREATE TABLE IF NOT EXISTS public.student_favorite_menu_items (
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  menu_item_id uuid NOT NULL REFERENCES public.menu_items(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT student_favorite_menu_items_pkey PRIMARY KEY (student_id, menu_item_id)
);

CREATE INDEX IF NOT EXISTS idx_student_favorite_menu_items_menu_item_id
  ON public.student_favorite_menu_items (menu_item_id);

CREATE INDEX IF NOT EXISTS idx_student_favorite_menu_items_student_created
  ON public.student_favorite_menu_items (student_id, created_at DESC);

ALTER TABLE public.student_favorite_menu_items ENABLE ROW LEVEL SECURITY;

-- SELECT: Authenticated, non-frozen Students may read ONLY their own favorite food rows.
DROP POLICY IF EXISTS "Students can view their own favorite menu items"
  ON public.student_favorite_menu_items;

CREATE POLICY "Students can view their own favorite menu items"
  ON public.student_favorite_menu_items
  FOR SELECT
  TO authenticated
  USING (
    student_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND p.role = 'student'::public.user_role
        AND p.is_frozen = false
    )
  );

-- INSERT: Authenticated, non-frozen Students may favorite menu items ONLY for themselves.
DROP POLICY IF EXISTS "Students can add their own favorite menu items"
  ON public.student_favorite_menu_items;

CREATE POLICY "Students can add their own favorite menu items"
  ON public.student_favorite_menu_items
  FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND p.role = 'student'::public.user_role
        AND p.is_frozen = false
    )
  );

-- DELETE: Authenticated, non-frozen Students may remove ONLY their own favorite food rows.
DROP POLICY IF EXISTS "Students can remove their own favorite menu items"
  ON public.student_favorite_menu_items;

CREATE POLICY "Students can remove their own favorite menu items"
  ON public.student_favorite_menu_items
  FOR DELETE
  TO authenticated
  USING (
    student_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND p.role = 'student'::public.user_role
        AND p.is_frozen = false
    )
  );

-- Privileges: strictly SELECT, INSERT, DELETE for authenticated (NO UPDATE).
REVOKE ALL PRIVILEGES ON TABLE public.student_favorite_menu_items
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, DELETE ON TABLE public.student_favorite_menu_items
  TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_favorite_menu_items
  TO service_role;
