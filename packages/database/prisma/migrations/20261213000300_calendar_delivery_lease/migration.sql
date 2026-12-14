BEGIN;
CREATE FUNCTION business.calendar_guard_delivery_lease()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  -- A competing claim can reach ON CONFLICT with an earlier snapshot of the outbox.
  IF NEW.state='sending' AND (OLD.attempts>=5 OR NOT (
      (OLD.state='pending' AND OLD.retry_at<=clock_timestamp())
      OR (OLD.state='sending' AND OLD.lease_until<=clock_timestamp()))) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION business.calendar_guard_delivery_lease() FROM PUBLIC;
CREATE TRIGGER calendar_delivery_lease_guard BEFORE UPDATE ON business.calendar_email_deliveries
  FOR EACH ROW EXECUTE FUNCTION business.calendar_guard_delivery_lease();
COMMIT;
