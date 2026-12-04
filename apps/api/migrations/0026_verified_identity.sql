-- Verified Flow/Tourify account exchange. No issuer/workspace grants are seeded.
-- Deployment owners provision those grants and a distinct login inheriting ONLY
-- heat_identity_runtime. The regular heat_api role cannot create memberships.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='heat_identity_runtime') THEN
    CREATE ROLE heat_identity_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO heat_identity_runtime;

ALTER TABLE users DROP CONSTRAINT users_auth_provider_check;
ALTER TABLE users ADD CONSTRAINT users_auth_provider_check
  CHECK (auth_provider IN ('anonymous','email','apple','google','host'));
ALTER TABLE heat_workspace_members ADD COLUMN expires_at TIMESTAMPTZ;
-- Applies to every query through the ordinary API, including nested membership
-- checks in the existing workspace/observation policies. Manual grants stay NULL.
CREATE POLICY heat_member_lease ON heat_workspace_members AS RESTRICTIVE
  FOR SELECT TO heat_api USING (expires_at IS NULL OR expires_at > now());

CREATE TABLE heat_identity_issuers (
  issuer TEXT PRIMARY KEY CHECK (issuer ~ '^[a-z][a-z0-9-]{0,63}$'),
  enabled BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE heat_identity_workspace_grants (
  issuer TEXT NOT NULL REFERENCES heat_identity_issuers(issuer) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY(issuer,workspace_id)
);
CREATE TABLE heat_identity_links (
  issuer TEXT NOT NULL REFERENCES heat_identity_issuers(issuer),
  external_subject TEXT NOT NULL CHECK (length(external_subject) BETWEEN 1 AND 128),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(issuer,external_subject), UNIQUE(user_id)
);
CREATE TABLE heat_identity_nonces (
  issuer TEXT NOT NULL REFERENCES heat_identity_issuers(issuer),
  nonce UUID NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(issuer,nonce)
);
CREATE INDEX heat_identity_nonces_expiry ON heat_identity_nonces(expires_at);
CREATE TABLE heat_identity_revocations (
  issuer TEXT NOT NULL REFERENCES heat_identity_issuers(issuer),
  external_subject TEXT NOT NULL CHECK (length(external_subject) BETWEEN 1 AND 128),
  workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
  revoked_before TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(issuer,external_subject,workspace_id)
);
CREATE TABLE heat_identity_codes (
  code_hash CHAR(64) PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  issuer TEXT NOT NULL REFERENCES heat_identity_issuers(issuer),
  external_subject TEXT NOT NULL CHECK (length(external_subject) BETWEEN 1 AND 128),
  workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
  challenge CHAR(43) NOT NULL,
  client_id TEXT NOT NULL CHECK (client_id='heat-ios'),
  redirect_uri TEXT NOT NULL CHECK (redirect_uri='heat://connect'),
  issued_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ
);
CREATE INDEX heat_identity_codes_expiry ON heat_identity_codes(expires_at);
CREATE TABLE heat_identity_session_links (
  token TEXT PRIMARY KEY REFERENCES sessions(token) ON DELETE CASCADE,
  issuer TEXT NOT NULL, external_subject TEXT NOT NULL,
  workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY(issuer,external_subject) REFERENCES heat_identity_links(issuer,external_subject)
);
CREATE INDEX heat_identity_sessions_scope ON heat_identity_session_links(issuer,external_subject,workspace_id);
REVOKE ALL ON heat_identity_issuers,heat_identity_workspace_grants,heat_identity_links,
  heat_identity_nonces,heat_identity_codes,heat_identity_session_links,heat_identity_revocations
  FROM PUBLIC,heat_api,heat_worker,heat_readonly,heat_identity_runtime;
GRANT ALL ON heat_identity_issuers,heat_identity_workspace_grants,heat_identity_links,
  heat_identity_nonces,heat_identity_codes,heat_identity_session_links,heat_identity_revocations TO heat_migrator;
GRANT SELECT,INSERT,UPDATE ON users,sessions TO heat_migrator;

-- Internal helpers are executable only by the migrator-owned public functions.
CREATE FUNCTION heat_identity_assert_scope(p_issuer TEXT,p_subject TEXT,p_workspace UUID,p_nonce UUID,p_expiry TIMESTAMPTZ,p_issued_at TIMESTAMPTZ)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  -- The same identity lock is taken by issuance, code exchange and revocation.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_issuer || ':' || p_subject, 0));
  IF p_issued_at IS NULL OR p_issued_at > date_trunc('second',now())
    OR p_issued_at < now()-interval '61 seconds' OR p_expiry <= now()
    OR p_expiry > p_issued_at+interval '60 seconds' OR EXISTS (
      SELECT 1 FROM public.heat_identity_revocations r WHERE r.issuer=p_issuer
        AND r.external_subject=p_subject AND r.workspace_id=p_workspace AND p_issued_at <= r.revoked_before
    ) OR NOT EXISTS (
    SELECT 1 FROM public.heat_identity_issuers i JOIN public.heat_identity_workspace_grants g USING(issuer)
    WHERE i.issuer=p_issuer AND i.enabled AND g.workspace_id=p_workspace
  ) THEN RAISE EXCEPTION 'Identity scope is unavailable' USING ERRCODE='28000'; END IF;
  INSERT INTO public.heat_identity_nonces(issuer,nonce,expires_at) VALUES(p_issuer,p_nonce,p_expiry);
  DELETE FROM public.heat_identity_nonces WHERE expires_at < now()-interval '1 day';
  DELETE FROM public.heat_identity_codes WHERE expires_at < now()-interval '1 day';
END $$;

CREATE FUNCTION heat_identity_issue(p_issuer TEXT,p_subject TEXT,p_workspace UUID,p_token TEXT)
RETURNS TABLE(user_id UUID,expires_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_user UUID; v_expiry TIMESTAMPTZ := now()+interval '1 hour';
BEGIN
  IF p_subject !~ '^[A-Za-z0-9][A-Za-z0-9:._@-]{0,127}$' OR p_token !~ '^heat_[A-Za-z0-9_-]{43}$' OR NOT EXISTS (
    SELECT 1 FROM public.heat_identity_issuers i JOIN public.heat_identity_workspace_grants g USING(issuer)
    WHERE i.issuer=p_issuer AND i.enabled AND g.workspace_id=p_workspace
  ) THEN RAISE EXCEPTION 'Identity scope is unavailable' USING ERRCODE='28000'; END IF;
  -- Serialize creation across API replicas without exposing provider subjects.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_issuer || ':' || p_subject, 0));
  SELECT l.user_id INTO v_user FROM public.heat_identity_links l WHERE l.issuer=p_issuer AND l.external_subject=p_subject;
  IF v_user IS NULL THEN
    v_user := gen_random_uuid();
    INSERT INTO public.users(id,auth_provider,auth_provider_id) VALUES(v_user,'host',p_issuer || ':' || p_subject);
    INSERT INTO public.heat_identity_links(issuer,external_subject,user_id) VALUES(p_issuer,p_subject,v_user);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=v_user AND u.status='active') THEN
    RAISE EXCEPTION 'Identity is unavailable' USING ERRCODE='28000';
  END IF;
  INSERT INTO public.heat_workspace_members(workspace_id,user_id,role,expires_at)
    VALUES(p_workspace,v_user,'viewer',v_expiry)
    ON CONFLICT ON CONSTRAINT heat_workspace_members_pkey DO UPDATE SET revoked_at=NULL,expires_at=v_expiry;
  INSERT INTO public.sessions(token,user_id,expires_at) VALUES(p_token,v_user,v_expiry);
  INSERT INTO public.heat_identity_session_links(token,issuer,external_subject,workspace_id)
    VALUES(p_token,p_issuer,p_subject,p_workspace);
  RETURN QUERY SELECT v_user,v_expiry;
END $$;

CREATE FUNCTION heat_identity_session(p_issuer TEXT,p_subject TEXT,p_workspace UUID,p_nonce UUID,p_expiry TIMESTAMPTZ,p_issued_at TIMESTAMPTZ,p_token TEXT)
RETURNS TABLE(user_id UUID,expires_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.heat_identity_assert_scope(p_issuer,p_subject,p_workspace,p_nonce,p_expiry,p_issued_at);
  RETURN QUERY SELECT * FROM public.heat_identity_issue(p_issuer,p_subject,p_workspace,p_token);
END $$;

CREATE FUNCTION heat_identity_authorize(p_issuer TEXT,p_subject TEXT,p_workspace UUID,p_nonce UUID,p_expiry TIMESTAMPTZ,p_issued_at TIMESTAMPTZ,p_code_hash TEXT,p_challenge TEXT,p_client TEXT,p_redirect TEXT)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_expiry TIMESTAMPTZ := now()+interval '2 minutes';
BEGIN
  PERFORM public.heat_identity_assert_scope(p_issuer,p_subject,p_workspace,p_nonce,p_expiry,p_issued_at);
  IF p_challenge !~ '^[A-Za-z0-9_-]{43}$' OR p_client <> 'heat-ios' OR p_redirect <> 'heat://connect'
    OR p_subject !~ '^[A-Za-z0-9][A-Za-z0-9:._@-]{0,127}$' THEN
    RAISE EXCEPTION 'Invalid authorization request' USING ERRCODE='28000'; END IF;
  INSERT INTO public.heat_identity_codes(code_hash,issuer,external_subject,workspace_id,challenge,client_id,redirect_uri,issued_at,expires_at)
    VALUES(p_code_hash,p_issuer,p_subject,p_workspace,p_challenge,p_client,p_redirect,p_issued_at,v_expiry);
  RETURN v_expiry;
END $$;

CREATE FUNCTION heat_identity_exchange(p_code_hash TEXT,p_challenge TEXT,p_client TEXT,p_redirect TEXT,p_token TEXT)
RETURNS TABLE(user_id UUID,expires_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_code public.heat_identity_codes%ROWTYPE;
BEGIN
  SELECT * INTO v_code FROM public.heat_identity_codes c WHERE c.code_hash=p_code_hash;
  IF NOT FOUND THEN RAISE EXCEPTION 'Authorization expired or is invalid' USING ERRCODE='28000'; END IF;
  -- Lock before taking the code row lock: revocation updates the same rows.
  -- A consistent ordering avoids deadlocks and creates a revocation barrier.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_code.issuer || ':' || v_code.external_subject, 0));
  SELECT * INTO v_code FROM public.heat_identity_codes c WHERE c.code_hash=p_code_hash FOR UPDATE;
  IF NOT FOUND OR p_challenge IS NULL OR p_client IS NULL OR p_redirect IS NULL
     OR v_code.consumed_at IS NOT NULL OR v_code.expires_at <= now()
     OR v_code.challenge <> p_challenge OR v_code.client_id <> p_client OR v_code.redirect_uri <> p_redirect
     OR EXISTS(SELECT 1 FROM public.heat_identity_revocations r WHERE r.issuer=v_code.issuer
       AND r.external_subject=v_code.external_subject AND r.workspace_id=v_code.workspace_id AND v_code.issued_at <= r.revoked_before) THEN
    RAISE EXCEPTION 'Authorization expired or is invalid' USING ERRCODE='28000'; END IF;
  UPDATE public.heat_identity_codes SET consumed_at=now() WHERE code_hash=p_code_hash;
  RETURN QUERY SELECT * FROM public.heat_identity_issue(v_code.issuer,v_code.external_subject,v_code.workspace_id,p_token);
END $$;

CREATE FUNCTION heat_identity_revoke(p_issuer TEXT,p_subject TEXT,p_workspace UUID,p_nonce UUID,p_expiry TIMESTAMPTZ,p_issued_at TIMESTAMPTZ)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.heat_identity_assert_scope(p_issuer,p_subject,p_workspace,p_nonce,p_expiry,p_issued_at);
  INSERT INTO public.heat_identity_revocations(issuer,external_subject,workspace_id,revoked_before)
    VALUES(p_issuer,p_subject,p_workspace,clock_timestamp())
    ON CONFLICT(issuer,external_subject,workspace_id) DO UPDATE SET revoked_before=EXCLUDED.revoked_before;
  UPDATE public.sessions s SET revoked_at=now() FROM public.heat_identity_session_links l
    WHERE s.token=l.token AND l.issuer=p_issuer AND l.external_subject=p_subject AND l.workspace_id=p_workspace;
  UPDATE public.heat_workspace_members m SET revoked_at=now() FROM public.heat_identity_links l
    WHERE m.user_id=l.user_id AND m.workspace_id=p_workspace AND l.issuer=p_issuer AND l.external_subject=p_subject;
  UPDATE public.heat_identity_codes SET consumed_at=now()
    WHERE issuer=p_issuer AND external_subject=p_subject AND workspace_id=p_workspace AND consumed_at IS NULL;
END $$;

ALTER FUNCTION heat_identity_assert_scope(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ) OWNER TO heat_migrator;
ALTER FUNCTION heat_identity_issue(TEXT,TEXT,UUID,TEXT) OWNER TO heat_migrator;
ALTER FUNCTION heat_identity_session(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT) OWNER TO heat_migrator;
ALTER FUNCTION heat_identity_authorize(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT,TEXT,TEXT,TEXT) OWNER TO heat_migrator;
ALTER FUNCTION heat_identity_exchange(TEXT,TEXT,TEXT,TEXT,TEXT) OWNER TO heat_migrator;
ALTER FUNCTION heat_identity_revoke(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ) OWNER TO heat_migrator;
REVOKE ALL ON FUNCTION heat_identity_assert_scope(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ),
  heat_identity_issue(TEXT,TEXT,UUID,TEXT),heat_identity_session(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT),
  heat_identity_authorize(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT,TEXT,TEXT,TEXT),
  heat_identity_exchange(TEXT,TEXT,TEXT,TEXT,TEXT),heat_identity_revoke(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ)
  FROM PUBLIC,heat_api,heat_worker,heat_readonly,heat_identity_runtime;
GRANT EXECUTE ON FUNCTION heat_identity_session(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT),
  heat_identity_authorize(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT,TEXT,TEXT,TEXT),
  heat_identity_exchange(TEXT,TEXT,TEXT,TEXT,TEXT),heat_identity_revoke(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ)
  TO heat_identity_runtime;

-- Rollback deliberately retains the compatible 'host' provider discriminator for
-- historical users. Revokes all broker sessions/memberships before removing leases.
-- Rollback: DROP FUNCTION IF EXISTS heat_identity_revoke(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ); DROP FUNCTION IF EXISTS heat_identity_authorize(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TEXT,TEXT,TEXT,TEXT); DROP FUNCTION IF EXISTS heat_identity_session(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TEXT); DROP FUNCTION IF EXISTS heat_identity_assert_scope(TEXT,UUID,UUID,TIMESTAMPTZ); UPDATE sessions s SET revoked_at=now() FROM heat_identity_session_links l WHERE s.token=l.token; UPDATE heat_workspace_members m SET revoked_at=now() FROM heat_identity_links l WHERE m.user_id=l.user_id; DROP FUNCTION IF EXISTS heat_identity_revoke(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ); DROP FUNCTION IF EXISTS heat_identity_exchange(TEXT,TEXT,TEXT,TEXT,TEXT); DROP FUNCTION IF EXISTS heat_identity_authorize(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT,TEXT,TEXT,TEXT); DROP FUNCTION IF EXISTS heat_identity_session(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT); DROP FUNCTION IF EXISTS heat_identity_issue(TEXT,TEXT,UUID,TEXT); DROP FUNCTION IF EXISTS heat_identity_assert_scope(TEXT,TEXT,UUID,UUID,TIMESTAMPTZ,TIMESTAMPTZ); DROP TABLE heat_identity_session_links; DROP TABLE heat_identity_codes; DROP TABLE heat_identity_nonces; DROP TABLE IF EXISTS heat_identity_revocations; DROP TABLE heat_identity_links; DROP TABLE heat_identity_workspace_grants; DROP TABLE heat_identity_issuers; DROP POLICY heat_member_lease ON heat_workspace_members; ALTER TABLE heat_workspace_members DROP COLUMN expires_at; REVOKE USAGE ON SCHEMA public FROM heat_identity_runtime; DROP ROLE heat_identity_runtime;
