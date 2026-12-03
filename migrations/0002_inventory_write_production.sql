-- Apply only to the verified production Inventory database after recording a D1 bookmark.
CREATE TABLE IF NOT EXISTS inventory_write_production_marker (
  id INTEGER PRIMARY KEY CHECK (id=1)
);
INSERT OR IGNORE INTO inventory_write_production_marker(id) VALUES (1);
