-- 001_init: durable chain projection.
-- Namespace for every row: (chain_id, contract). Addresses/hashes are lowercase 0x-hex text.
-- Money and nonces are NUMERIC(78,0) (fits uint256 exactly); never floating point.

CREATE TABLE IF NOT EXISTS blocks (
  chain_id     integer  NOT NULL,
  contract     text     NOT NULL CHECK (contract ~ '^0x[0-9a-f]{40}$'),
  number       bigint   NOT NULL CHECK (number >= 0),
  hash         text     NOT NULL CHECK (hash ~ '^0x[0-9a-f]{64}$'),
  parent_hash  text     NOT NULL CHECK (parent_hash ~ '^0x[0-9a-f]{64}$'),
  timestamp    bigint   NOT NULL,
  PRIMARY KEY (chain_id, contract, number),          -- one canonical header per height
  UNIQUE (chain_id, contract, hash)
);

CREATE TABLE IF NOT EXISTS events (
  chain_id      integer NOT NULL,
  contract      text    NOT NULL,
  block_hash    text    NOT NULL,
  tx_hash       text    NOT NULL CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  log_index     integer NOT NULL CHECK (log_index >= 0),
  block_number  bigint  NOT NULL,
  tx_index      integer NOT NULL CHECK (tx_index >= 0),
  kind          text    NOT NULL CHECK (kind IN ('deposit', 'withdrawal')),
  owner         text    NOT NULL CHECK (owner ~ '^0x[0-9a-f]{40}$'),
  recipient     text    NULL     CHECK (recipient ~ '^0x[0-9a-f]{40}$'),
  amount_wei    numeric(78,0) NOT NULL CHECK (amount_wei > 0),
  nonce         numeric(78,0) NULL CHECK (nonce >= 0),
  -- Event identity: an event is defined by the block it was included in, so the same tx
  -- re-mined on a replacement branch is a different event row (old one is rolled back).
  PRIMARY KEY (chain_id, contract, block_hash, tx_hash, log_index),
  -- Events can only reference a stored canonical header.
  FOREIGN KEY (chain_id, contract, block_hash) REFERENCES blocks (chain_id, contract, hash),
  CHECK ((kind = 'deposit'    AND recipient IS NULL     AND nonce IS NULL) OR
         (kind = 'withdrawal' AND recipient IS NOT NULL AND nonce IS NOT NULL))
);

-- History: owner activity newest-first by (block, txIndex, logIndex). Serves both the first
-- page and keyset continuation with a single index range scan.
CREATE INDEX IF NOT EXISTS events_owner_history
  ON events (chain_id, contract, owner, block_number DESC, tx_index DESC, log_index DESC);

-- Rollback: find everything above the common ancestor.
CREATE INDEX IF NOT EXISTS events_block_number ON events (chain_id, contract, block_number);

-- At most one canonical successful withdrawal per (owner, nonce). Enforced by the DB, so even an
-- indexer bug cannot project a double debit for one authorization.
CREATE UNIQUE INDEX IF NOT EXISTS events_owner_nonce_unique
  ON events (chain_id, contract, owner, nonce) WHERE kind = 'withdrawal';

CREATE TABLE IF NOT EXISTS accounts (
  chain_id     integer NOT NULL,
  contract     text    NOT NULL,
  owner        text    NOT NULL CHECK (owner ~ '^0x[0-9a-f]{40}$'),
  balance_wei  numeric(78,0) NOT NULL DEFAULT 0 CHECK (balance_wei >= 0),
  nonce        numeric(78,0) NOT NULL DEFAULT 0 CHECK (nonce >= 0),
  PRIMARY KEY (chain_id, contract, owner)
);

CREATE TABLE IF NOT EXISTS checkpoints (
  chain_id      integer NOT NULL,
  contract      text    NOT NULL,
  source        text    NOT NULL CHECK (source IN ('live', 'synthetic')),
  deploy_block  bigint  NOT NULL,
  block_number  bigint  NOT NULL,      -- last fully committed block
  block_hash    text    NOT NULL,
  chain_head    bigint  NOT NULL,      -- last head observed by the indexer
  stale         boolean NOT NULL DEFAULT false,
  stale_reason  text    NULL,
  heartbeat_at  timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, contract)
);

-- Durable pending work for the in-memory scheduler (the queue is rebuilt from here on restart).
CREATE TABLE IF NOT EXISTS retry_jobs (
  chain_id    integer NOT NULL,
  contract    text    NOT NULL,
  id          text    NOT NULL CHECK (id ~ '^[A-Za-z0-9:_-]{1,80}$'),
  from_block  bigint  NOT NULL,
  to_block    bigint  NOT NULL CHECK (to_block >= from_block),
  attempts    integer NOT NULL DEFAULT 0,
  due_ms      bigint  NOT NULL,
  priority    smallint NOT NULL CHECK (priority BETWEEN 0 AND 9),
  last_error  text    NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, contract, id)
);
