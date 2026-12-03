CREATE TABLE IF NOT EXISTS t_news_batch_receipt (
  artifact_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  run_id BIGINT UNSIGNED NOT NULL,
  source VARCHAR(16) NOT NULL,
  digest CHAR(64) NOT NULL,
  generated_at DATETIME(3) NOT NULL,
  item_count INT UNSIGNED NOT NULL,
  keys_hash CHAR(64) NOT NULL,
  committed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_news_batch_source_time(source, generated_at)
) ENGINE=InnoDB;
