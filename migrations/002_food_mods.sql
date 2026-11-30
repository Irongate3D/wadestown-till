-- Wadestown Till: food mods (kind = 'food'), each tied to one specific item.
-- Run ONCE against the live D1 database BEFORE deploying the new code:
--   npx wrangler d1 execute wadestown_till --remote --file=./migrations/002_food_mods.sql

-- 1. Mods get a kind: 'coffee' (all existing mods) or 'food'
ALTER TABLE mods ADD COLUMN kind TEXT NOT NULL DEFAULT 'coffee';

-- 2. The five food mods. Each row looks the item up by name, so it still works if the ids differ
--    from the seed, and inserts nothing if no item has that name.
--    NOTE: the pie mods go on the "Savoury Pie" item. Change the name below if you meant another pie.
INSERT INTO mods (name, price, category, sort_order, item_ids, kind)
  SELECT '2xKransky',     3.0, 'Options',  0, CAST(id AS TEXT), 'food' FROM items WHERE name = 'Kransky Puff';
INSERT INTO mods (name, price, category, sort_order, item_ids, kind)
  SELECT '2xFirecracker', 3.0, 'Options',  1, CAST(id AS TEXT), 'food' FROM items WHERE name = 'Firecracker';
INSERT INTO mods (name, price, category, sort_order, item_ids, kind)
  SELECT '3xCheeseRoll',  4.0, 'Options',  2, CAST(id AS TEXT), 'food' FROM items WHERE name = 'Cheese Roll';
INSERT INTO mods (name, price, category, sort_order, item_ids, kind)
  SELECT 'Steak',         1.0, 'Pie Type', 3, CAST(id AS TEXT), 'food' FROM items WHERE name = 'Savoury Pie';
INSERT INTO mods (name, price, category, sort_order, item_ids, kind)
  SELECT 'ButterChicken', 2.0, 'Pie Type', 4, CAST(id AS TEXT), 'food' FROM items WHERE name = 'Savoury Pie';
