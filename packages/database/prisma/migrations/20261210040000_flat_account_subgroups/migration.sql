BEGIN;

ALTER TABLE accounting.account_groups NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting.account_groups DISABLE TRIGGER trg_account_groups_validate;

-- Keep the assignments and availability of any subgroups from the previous hierarchy.
UPDATE accounting.account_groups AS child
SET status = 'archived', version = child.version + 1
FROM accounting.account_groups AS parent
WHERE (parent.tenant_id,parent.company_id,parent.id,parent.classification) =
      (child.tenant_id,child.company_id,child.parent_id,child.classification)
  AND parent.status <> 'active' AND child.status = 'active';

-- A name used under several former parents now needs to be unique within its type.
-- Prefer retaining the existing top-level name. Keep every subgroup's identity.
DO $$
DECLARE
  item record;
  candidate text;
  attempt integer;
BEGIN
  FOR item IN
    SELECT id, tenant_id, company_id, classification, name
    FROM (
      SELECT g.*, row_number() OVER (
        PARTITION BY tenant_id, company_id, classification, lower(name)
        ORDER BY (parent_id IS NOT NULL), id
      ) AS rank
      FROM accounting.account_groups AS g
      WHERE status <> 'deleted'
    ) AS names
    WHERE rank > 1
    ORDER BY tenant_id, company_id, classification, lower(name), id
  LOOP
    attempt := 2;
    LOOP
      candidate := rtrim(left(item.name, 106)) || ' (' || attempt::text || ')';
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM accounting.account_groups AS g
        WHERE (g.tenant_id,g.company_id,g.classification)=(item.tenant_id,item.company_id,item.classification)
          AND g.status <> 'deleted' AND lower(g.name) = lower(candidate)
      );
      attempt := attempt + 1;
    END LOOP;

    UPDATE accounting.account_groups SET name = candidate, version = version + 1 WHERE id = item.id;
  END LOOP;
END $$;

ALTER TABLE accounting.account_groups DROP COLUMN parent_id;
CREATE UNIQUE INDEX uq_account_groups_name
  ON accounting.account_groups (tenant_id, company_id, classification, lower(name))
  WHERE status <> 'deleted';

CREATE OR REPLACE FUNCTION accounting.check_account_group_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    (NEW.id, NEW.tenant_id, NEW.company_id, NEW.classification)
      IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.company_id, OLD.classification)
    OR OLD.status = 'deleted'
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'active' THEN
    RAISE EXCEPTION 'New subgroups must be active' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'deleted' AND EXISTS (
    SELECT 1 FROM accounting.accounts a
    WHERE (a.tenant_id,a.company_id,a.account_group_id) = (NEW.tenant_id,NEW.company_id,NEW.id)
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_IN_USE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION accounting.check_account_group_assignment()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.account_group_id IS NULL OR (TG_OP = 'UPDATE'
    AND (NEW.account_group_id, NEW.classification) IS NOT DISTINCT FROM (OLD.account_group_id, OLD.classification))
  THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM accounting.account_groups g
    WHERE (g.tenant_id,g.company_id,g.id,g.classification) =
      (NEW.tenant_id,NEW.company_id,NEW.account_group_id,NEW.classification)
      AND g.status = 'active'
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_GROUP_NOT_ASSIGNABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE accounting.account_groups ENABLE TRIGGER trg_account_groups_validate;
ALTER TABLE accounting.account_groups FORCE ROW LEVEL SECURITY;

COMMIT;
