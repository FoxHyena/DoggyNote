ALTER TABLE users ADD COLUMN person_color TEXT
  CHECK (person_color IS NULL OR person_color IN ('sky','ball','lilac','collar','gold','peach'));
