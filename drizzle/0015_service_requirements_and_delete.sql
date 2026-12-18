-- "Requires other service" can now say WHICH service. Null or empty keeps the
-- old rule: the service needs any other service that does not itself need one.
-- The client needs at least one of the listed services to choose it.
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "required_service_ids" uuid[];

-- Deletes a service that no signed proposal uses, with everything that hangs
-- off it, in one transaction. Every foreign key on services is NO ACTION, so
-- the children have to go first, and doing it in one function means a failure
-- half way leaves nothing half deleted.
--
-- It refuses (and changes nothing) when a signed proposal has the service on
-- it, or when an onboarding question is shown only to clients who buy it.
-- SECURITY INVOKER, so the caller's own row level security still applies.
CREATE OR REPLACE FUNCTION public.delete_unused_service(p_service_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_page_ids uuid[];
BEGIN
  IF EXISTS (
    SELECT 1 FROM proposal_line_items
    WHERE service_id = p_service_id
       OR service_tier_id IN (SELECT id FROM service_tiers WHERE service_id = p_service_id)
  ) THEN
    RAISE EXCEPTION 'service_in_use';
  END IF;

  IF EXISTS (SELECT 1 FROM intake_conditions WHERE condition_service_id = p_service_id) THEN
    RAISE EXCEPTION 'service_has_intake_conditions';
  END IF;

  SELECT coalesce(array_agg(id), '{}') INTO v_page_ids
  FROM pages WHERE service_id = p_service_id;

  DELETE FROM proposal_page_settings WHERE page_id = ANY (v_page_ids);
  DELETE FROM content_blocks WHERE page_id = ANY (v_page_ids);
  DELETE FROM pages WHERE id = ANY (v_page_ids);

  DELETE FROM service_tiers WHERE service_id = p_service_id;
  DELETE FROM service_inclusions WHERE service_id = p_service_id;
  DELETE FROM service_client_obligations WHERE service_id = p_service_id;
  DELETE FROM service_disclaimers WHERE service_id = p_service_id;

  UPDATE services
  SET required_service_ids = array_remove(required_service_ids, p_service_id)
  WHERE p_service_id = ANY (required_service_ids);

  DELETE FROM services WHERE id = p_service_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'service_not_deleted';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_unused_service(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_unused_service(uuid) TO authenticated, service_role;
