-- Fictional schemas for the disposable MySQL conformance runner only.
CREATE DATABASE fixturecore;
CREATE DATABASE fixturesales;
CREATE DATABASE fixtureexcluded;
CREATE DATABASE fixtureprivate;

CREATE TABLE fixturecore.accounts (
  tenant_id INT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  label VARCHAR(64) NOT NULL,
  PRIMARY KEY (tenant_id, account_id),
  UNIQUE KEY uq_account_label (tenant_id, label)
) ENGINE=InnoDB;

CREATE TABLE fixtureexcluded.archive (
  archive_id BIGINT UNSIGNED NOT NULL PRIMARY KEY
) ENGINE=InnoDB;

CREATE TABLE fixtureprivate.hidden (
  hidden_id INT NOT NULL PRIMARY KEY
) ENGINE=InnoDB;

CREATE TABLE fixturesales.orders (
  order_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tenant_id INT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  external_ref VARCHAR(64) NOT NULL,
  total DECIMAL(12,2) NOT NULL DEFAULT 0,
  archive_id BIGINT UNSIGNED NULL,
  memo VARCHAR(64) NULL,
  KEY ix_order_account (tenant_id, account_id),
  UNIQUE KEY uq_order_ref (tenant_id, external_ref),
  KEY ix_order_archive (archive_id),
  CONSTRAINT fk_order_account FOREIGN KEY (tenant_id, account_id)
    REFERENCES fixturecore.accounts (tenant_id, account_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_order_archive FOREIGN KEY (archive_id)
    REFERENCES fixtureexcluded.archive (archive_id) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB;

CREATE TABLE fixturesales.dual_refs (
  row_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tenant_id INT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  billing_tenant INT UNSIGNED NULL,
  billing_account BIGINT UNSIGNED NULL,
  KEY ix_dual_primary (tenant_id, account_id),
  KEY ix_dual_billing (billing_tenant, billing_account),
  CONSTRAINT fk_dual_primary FOREIGN KEY (tenant_id, account_id)
    REFERENCES fixturecore.accounts (tenant_id, account_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_dual_billing FOREIGN KEY (billing_tenant, billing_account)
    REFERENCES fixturecore.accounts (tenant_id, account_id) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB;

CREATE VIEW fixturesales.order_summary AS
  SELECT order_id, total FROM fixturesales.orders;

-- Only fictional values. The scanner gets metadata privileges, not SELECT.
INSERT INTO fixturecore.accounts VALUES (1, 2, 'fixture_row_only_marker_5f9e1');
INSERT INTO fixtureexcluded.archive VALUES (3);
INSERT INTO fixtureprivate.hidden VALUES (4);
INSERT INTO fixturesales.orders (tenant_id, account_id, external_ref, total, archive_id)
  VALUES (1, 2, 'fixture_only_order', 12.50, 3);
INSERT INTO fixturesales.dual_refs (tenant_id, account_id, billing_tenant, billing_account)
  VALUES (1, 2, 1, 2);
