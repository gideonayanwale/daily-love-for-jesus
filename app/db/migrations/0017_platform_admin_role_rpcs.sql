-- Server-only, transactional fallbacks for account role changes.
-- The app normally uses direct Supabase PostgreSQL. These RPCs let the backend
-- use its service-role REST client when that direct connection is unavailable.
CREATE OR REPLACE FUNCTION public.set_platform_user_role(
  p_requester_id uuid,
  p_target_user_id uuid,
  p_target_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_super_admin_id uuid;
  v_updated public.users%ROWTYPE;
BEGIN
  SELECT super_admin_user_id
    INTO v_super_admin_id
  FROM public.platform_admin_settings
  WHERE id = 'primary'
  FOR UPDATE;

  IF v_super_admin_id IS NULL OR p_requester_id IS DISTINCT FROM v_super_admin_id THEN
    RAISE EXCEPTION 'Only the current Super Admin may change platform roles'
      USING ERRCODE = '42501';
  END IF;

  IF p_target_role NOT IN ('user', 'admin', 'elevated_admin') THEN
    RAISE EXCEPTION 'Unsupported platform role';
  END IF;

  IF p_target_user_id IS NULL OR p_target_user_id = v_super_admin_id THEN
    RAISE EXCEPTION 'The active Super Admin cannot be changed with this operation'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.users
    SET role = p_target_role,
        updated_at = now()
  WHERE id = p_target_user_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, action, resource_type, resource_id, metadata, occurred_at
  )
  VALUES (
    p_requester_id,
    'elevate_user_role',
    'user',
    p_target_user_id::text,
    jsonb_build_object('targetRole', p_target_role),
    now()
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'role', v_updated.role,
    'updatedAt', v_updated.updated_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.transfer_platform_super_admin(
  p_requester_id uuid,
  p_target_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_super_admin_id uuid;
  v_target_role text;
BEGIN
  SELECT super_admin_user_id
    INTO v_super_admin_id
  FROM public.platform_admin_settings
  WHERE id = 'primary'
  FOR UPDATE;

  IF v_super_admin_id IS NULL OR p_requester_id IS DISTINCT FROM v_super_admin_id THEN
    RAISE EXCEPTION 'Only the current Super Admin may transfer platform authority'
      USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL OR p_target_user_id = v_super_admin_id THEN
    RAISE EXCEPTION 'Choose a different successor';
  END IF;

  SELECT role
    INTO v_target_role
  FROM public.users
  WHERE id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The selected user does not exist' USING ERRCODE = 'P0002';
  END IF;

  IF v_target_role <> 'elevated_admin' THEN
    RAISE EXCEPTION 'Only an existing Elevated Admin can become Super Admin';
  END IF;

  UPDATE public.users
    SET role = 'elevated_admin', updated_at = now()
  WHERE id = v_super_admin_id;

  UPDATE public.users
    SET role = 'superadmin', updated_at = now()
  WHERE id = p_target_user_id;

  UPDATE public.platform_admin_settings
    SET super_admin_user_id = p_target_user_id,
        updated_by = p_requester_id,
        updated_at = now()
  WHERE id = 'primary';

  INSERT INTO public.audit_logs (
    actor_id, action, resource_type, resource_id, metadata, occurred_at
  )
  VALUES (
    p_requester_id,
    'transfer_super_admin',
    'user',
    p_target_user_id::text,
    jsonb_build_object(
      'previousSuperAdminId', p_requester_id,
      'nextSuperAdminId', p_target_user_id
    ),
    now()
  );

  RETURN jsonb_build_object(
    'previousSuperAdminId', p_requester_id,
    'superAdminId', p_target_user_id,
    'message', 'Super Admin authority transferred; the previous owner remains an Elevated Admin.'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_platform_user_role(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.transfer_platform_super_admin(uuid, uuid) FROM PUBLIC;

DO $permissions$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_platform_user_role(uuid, uuid, text) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.transfer_platform_super_admin(uuid, uuid) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.set_platform_user_role(uuid, uuid, text) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.transfer_platform_super_admin(uuid, uuid) FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.set_platform_user_role(uuid, uuid, text) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.transfer_platform_super_admin(uuid, uuid) TO service_role';
  END IF;
END
$permissions$;
