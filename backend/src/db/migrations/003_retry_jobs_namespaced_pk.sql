-- Retry job ids are only unique within one deployment namespace. Databases created by an early
-- version of 001 have PRIMARY KEY (id); rebuild it as (chain_id, contract, id) everywhere.
ALTER TABLE retry_jobs DROP CONSTRAINT IF EXISTS retry_jobs_pkey;
ALTER TABLE retry_jobs ADD CONSTRAINT retry_jobs_pkey PRIMARY KEY (chain_id, contract, id);
