DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM ios_release) THEN
    RAISE EXCEPTION 'Wait for iOS downloads to expire and be collected before rollback';
  END IF;
END $$;
DROP TABLE ios_release;
