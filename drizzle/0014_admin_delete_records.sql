-- DELETING TEST PROPOSALS AND CLIENTS FROM THE ADMIN.
--
-- Additive only: two functions, nothing else changes. Each one checks the
-- rules again inside the transaction, deletes the children in the order the
-- foreign keys need, and writes one audit row saying who deleted what. If any
-- step fails the whole delete rolls back.
--
-- What can never be deleted: anything signed, anything with a payment, a
-- contract document or onboarding answers, and any client tied to Pinch or
-- Xero. The server action shows the reason; these functions are the backstop.
--
-- Only the service role may call them. The server action checks the staff
-- session first and then calls through the service role client.
--
-- Nothing here calls Make, Pinch, Xero or sends an email. There are no
-- triggers on these tables.

CREATE OR REPLACE FUNCTION public.admin_delete_proposal(
  p_proposal_id uuid,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  p public.proposals%ROWTYPE;
  v_client_name text;
  v_venue_name text;
BEGIN
  -- The row lock also blocks a payment or document being added to this
  -- proposal while the delete is running.
  SELECT * INTO p FROM public.proposals WHERE id = p_proposal_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LYP_NOT_FOUND';
  END IF;

  IF p.status::text NOT IN ('draft', 'sent', 'superseded')
     OR p.signed_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.payments WHERE proposal_id = p.id)
     OR EXISTS (SELECT 1 FROM public.documents WHERE proposal_id = p.id)
     OR EXISTS (SELECT 1 FROM public.intake_responses WHERE proposal_id = p.id)
  THEN
    RAISE EXCEPTION 'LYP_PROPOSAL_LOCKED';
  END IF;

  SELECT name INTO v_client_name FROM public.clients WHERE id = p.client_id;
  SELECT name INTO v_venue_name FROM public.venues WHERE id = p.venue_id;

  DELETE FROM public.integration_jobs WHERE proposal_id = p.id;
  DELETE FROM public.internal_notes WHERE proposal_id = p.id;
  DELETE FROM public.proposal_line_items WHERE proposal_id = p.id;
  DELETE FROM public.proposal_page_settings WHERE proposal_id = p.id;
  -- proposal_followups and proposal_followup_sends cascade, and a newer
  -- version pointing at this one has its supersedes_id set to null.
  DELETE FROM public.proposals WHERE id = p.id;

  INSERT INTO public.audit_events (entity_type, entity_id, action, actor_id, actor_type, metadata)
  VALUES (
    'proposal', p.id, 'PROPOSAL_DELETED', p_actor_id, 'staff',
    jsonb_build_object(
      'clientId', p.client_id,
      'clientName', v_client_name,
      'venueName', v_venue_name,
      'status', p.status::text,
      'version', p.version
    )
  );

  RETURN jsonb_build_object('clientName', v_client_name);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_client(
  p_client_id uuid,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  c public.clients%ROWTYPE;
  v_proposals int;
  v_venues int;
  v_contacts int;
BEGIN
  SELECT * INTO c FROM public.clients WHERE id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LYP_NOT_FOUND';
  END IF;

  -- A request token means a Xero contact may already be on its way back.
  IF COALESCE(
       NULLIF(btrim(c.pinch_payer_id), ''),
       NULLIF(btrim(c.xero_contact_id), ''),
       NULLIF(btrim(c.xero_request_token), '')
     ) IS NOT NULL
  THEN
    RAISE EXCEPTION 'LYP_CLIENT_LINKED';
  END IF;

  PERFORM 1 FROM public.proposals WHERE client_id = c.id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.proposals pr
    WHERE pr.client_id = c.id
      AND (
        pr.status::text NOT IN ('draft', 'sent', 'superseded')
        OR pr.signed_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.payments WHERE proposal_id = pr.id)
        OR EXISTS (SELECT 1 FROM public.documents WHERE proposal_id = pr.id)
        OR EXISTS (SELECT 1 FROM public.intake_responses WHERE proposal_id = pr.id)
      )
  ) THEN
    RAISE EXCEPTION 'LYP_CLIENT_HAS_SIGNED';
  END IF;

  -- One of their venues on somebody else's proposal would stop the venue
  -- delete. Say so plainly rather than fail on a foreign key.
  IF EXISTS (
    SELECT 1 FROM public.proposals pr
    JOIN public.venues v ON v.id = pr.venue_id
    WHERE v.client_id = c.id AND pr.client_id IS DISTINCT FROM c.id
  ) THEN
    RAISE EXCEPTION 'LYP_VENUE_IN_USE';
  END IF;

  SELECT count(*) INTO v_proposals FROM public.proposals WHERE client_id = c.id;
  SELECT count(*) INTO v_venues FROM public.venues WHERE client_id = c.id;
  SELECT count(*) INTO v_contacts FROM public.contacts WHERE client_id = c.id;

  DELETE FROM public.integration_jobs
    WHERE proposal_id IN (SELECT id FROM public.proposals WHERE client_id = c.id);
  DELETE FROM public.internal_notes
    WHERE proposal_id IN (SELECT id FROM public.proposals WHERE client_id = c.id);
  DELETE FROM public.proposal_line_items
    WHERE proposal_id IN (SELECT id FROM public.proposals WHERE client_id = c.id);
  DELETE FROM public.proposal_page_settings
    WHERE proposal_id IN (SELECT id FROM public.proposals WHERE client_id = c.id);
  DELETE FROM public.proposals WHERE client_id = c.id;
  DELETE FROM public.contacts WHERE client_id = c.id;
  DELETE FROM public.venues WHERE client_id = c.id;
  DELETE FROM public.clients WHERE id = c.id;

  INSERT INTO public.audit_events (entity_type, entity_id, action, actor_id, actor_type, metadata)
  VALUES (
    'client', c.id, 'CLIENT_DELETED', p_actor_id, 'staff',
    jsonb_build_object(
      'clientName', c.name,
      'clientEmail', c.email,
      'proposals', v_proposals,
      'venues', v_venues,
      'contacts', v_contacts
    )
  );

  RETURN jsonb_build_object(
    'proposals', v_proposals,
    'venues', v_venues,
    'contacts', v_contacts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_proposal(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_delete_client(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_proposal(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_delete_client(uuid, uuid) TO service_role;
