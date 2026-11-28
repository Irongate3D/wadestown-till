-- Wadestown Till: per-item mods + Size mods (6oz / 12oz)
-- Run ONCE against the live D1 database BEFORE deploying the new code:
--   npx wrangler d1 execute wadestown_till --remote --file=./migrations/001_size_mods.sql

-- 1. Let a mod be limited to specific items (NULL/empty = every item with mods, as before)
ALTER TABLE mods ADD COLUMN item_ids TEXT;

-- 2. Size mods. Negative sort_order puts the Size group at the top of the mods popup.
INSERT INTO mods (name, price, category, sort_order) VALUES
 ('6oz',  0.0, 'Size', -2),
 ('12oz', 0.7, 'Size', -1);

-- 3. Limit them to Latte, Cappuccino, Mochaccino, Chai Latte, Hot Chocolate, Matcha Latte
--    (looked up by name, so it still works if the item ids differ from the seed: 5,6,8,11,20,21)
UPDATE mods
   SET item_ids = (SELECT group_concat(id) FROM items
                    WHERE name IN ('Latte','Cappuccino','Mochaccino','Chai Latte','Hot Chocolate','Matcha Latte'))
 WHERE category = 'Size';
