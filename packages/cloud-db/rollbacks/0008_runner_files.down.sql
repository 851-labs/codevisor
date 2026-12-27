DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM runner_file) THEN
    RAISE EXCEPTION 'Move or retire runner attachments before rollback';
  END IF;
END $$;
DROP TABLE runner_file;
