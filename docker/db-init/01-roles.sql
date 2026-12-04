-- Runs once when a database volume is first created.
-- Read-only login for the API (least privilege). The password is a local-only dummy.
CREATE ROLE andx_reader LOGIN PASSWORD 'andx-reader-local-only';
