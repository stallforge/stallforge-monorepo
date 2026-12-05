-- An issued number is never deleted and never changed; the only allowed update is the one void.
CREATE OR REPLACE FUNCTION number_issued_guard() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'issued numbers are never deleted' USING ERRCODE = '23000';
  END IF;
  IF OLD.voided_at IS NOT NULL
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.store_id IS DISTINCT FROM OLD.store_id OR NEW.series_id IS DISTINCT FROM OLD.series_id
     OR NEW.seq IS DISTINCT FROM OLD.seq OR NEW.formatted IS DISTINCT FROM OLD.formatted
     OR NEW.document_type IS DISTINCT FROM OLD.document_type OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at THEN
    RAISE EXCEPTION 'an issued number can only be voided once' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER number_issued_guard BEFORE UPDATE OR DELETE ON number_issued
  FOR EACH ROW EXECUTE FUNCTION number_issued_guard();
