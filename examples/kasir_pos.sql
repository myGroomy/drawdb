-- =====================================================================
-- Sistem Kasir (POS) - Contoh Lengkap MySQL 8
-- Mencakup: DDL, Trigger (DELIMITER), DML (INSERT), dan Query Laporan
-- =====================================================================

-- Bersihkan tabel lama (urutan child -> parent agar FK tidak bentrok)
DROP TABLE IF EXISTS `stock_logs`;
DROP TABLE IF EXISTS `transaction_items`;
DROP TABLE IF EXISTS `transactions`;
DROP TABLE IF EXISTS `products`;
DROP TABLE IF EXISTS `categories`;
DROP TABLE IF EXISTS `users`;

-- =====================================================================
-- 1. DDL (Struktur Tabel & Relasi)
-- =====================================================================

CREATE TABLE `users` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL,
  `email` VARCHAR(150) NOT NULL UNIQUE,
  `role` ENUM('admin', 'cashier') NOT NULL DEFAULT 'cashier',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) COMMENT='Akun admin dan kasir';

CREATE TABLE `categories` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL UNIQUE,
  `description` VARCHAR(255) DEFAULT NULL
) COMMENT='Kategori produk';

CREATE TABLE `products` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `category_id` INT UNSIGNED NOT NULL,
  `sku` VARCHAR(50) NOT NULL UNIQUE,
  `name` VARCHAR(150) NOT NULL,
  `price` DECIMAL(12, 2) NOT NULL,
  `stock` INT NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_products_category` (`category_id`),
  FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) COMMENT='Master data produk dan stok';

CREATE TABLE `transactions` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `invoice_no` VARCHAR(50) NOT NULL UNIQUE,
  `cashier_id` INT UNSIGNED NOT NULL,
  `payment_method` ENUM('cash', 'qris', 'debit', 'credit') NOT NULL DEFAULT 'cash',
  `total_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `paid_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `status` ENUM('pending', 'paid', 'cancelled') NOT NULL DEFAULT 'paid',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_transactions_cashier` (`cashier_id`),
  FOREIGN KEY (`cashier_id`) REFERENCES `users`(`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) COMMENT='Header transaksi penjualan';

CREATE TABLE `transaction_items` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `transaction_id` INT UNSIGNED NOT NULL,
  `product_id` INT UNSIGNED NOT NULL,
  `quantity` INT UNSIGNED NOT NULL,
  `unit_price` DECIMAL(12, 2) NOT NULL,
  `subtotal` DECIMAL(12, 2) NOT NULL,
  INDEX `idx_items_transaction` (`transaction_id`),
  INDEX `idx_items_product` (`product_id`),
  FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`)
    ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (`product_id`) REFERENCES `products`(`id`)
    ON UPDATE CASCADE ON DELETE RESTRICT
) COMMENT='Detail item per transaksi';

CREATE TABLE `stock_logs` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `product_id` INT UNSIGNED NOT NULL,
  `change_qty` INT NOT NULL,
  `note` VARCHAR(255) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_stock_logs_product` (`product_id`),
  FOREIGN KEY (`product_id`) REFERENCES `products`(`id`)
    ON UPDATE CASCADE ON DELETE CASCADE
) COMMENT='Riwayat mutasi stok otomatis dari trigger';

-- =====================================================================
-- 2. TRIGGER (Otomatisasi Validasi Stok, Mutasi, & Total Transaksi)
-- =====================================================================

DELIMITER //

CREATE TRIGGER `trg_before_item_insert`
BEFORE INSERT ON `transaction_items`
FOR EACH ROW
BEGIN
  DECLARE current_stock INT DEFAULT 0;

  SELECT `stock` INTO current_stock
  FROM `products`
  WHERE `id` = NEW.product_id;

  IF current_stock < NEW.quantity THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Stok produk tidak mencukupi untuk transaksi ini';
  END IF;

  SET NEW.subtotal = NEW.quantity * NEW.unit_price;
END //

CREATE TRIGGER `trg_after_item_insert`
AFTER INSERT ON `transaction_items`
FOR EACH ROW
BEGIN
  UPDATE `products`
  SET `stock` = `stock` - NEW.quantity
  WHERE `id` = NEW.product_id;

  INSERT INTO `stock_logs` (`product_id`, `change_qty`, `note`)
  VALUES (
    NEW.product_id,
    -NEW.quantity,
    CONCAT('Penjualan transaksi #', NEW.transaction_id)
  );

  UPDATE `transactions`
  SET `total_amount` = (
    SELECT COALESCE(SUM(`subtotal`), 0)
    FROM `transaction_items`
    WHERE `transaction_id` = NEW.transaction_id
  )
  WHERE `id` = NEW.transaction_id;
END //

DELIMITER ;

-- =====================================================================
-- 3. DML (Data Awal & Contoh Transaksi)
-- =====================================================================

INSERT INTO `users` (`name`, `email`, `role`) VALUES
  ('Rina Admin', 'rina@kasir.local', 'admin'),
  ('Budi Kasir', 'budi@kasir.local', 'cashier');

INSERT INTO `categories` (`name`, `description`) VALUES
  ('Minuman', 'Kopi, teh, dan minuman dingin'),
  ('Makanan', 'Roti, pastry, dan makanan ringan');

INSERT INTO `products` (`category_id`, `sku`, `name`, `price`, `stock`) VALUES
  (1, 'MNM-001', 'Kopi Susu Gula Aren', 22000.00, 50),
  (1, 'MNM-002', 'Matcha Latte', 28000.00, 30),
  (2, 'MKN-001', 'Croissant Butter', 25000.00, 20),
  (2, 'MKN-002', 'Sandwich Ayam', 32000.00, 15);

-- Transaksi #1 (total_amount akan diisi otomatis oleh trigger)
INSERT INTO `transactions` (`invoice_no`, `cashier_id`, `payment_method`, `paid_amount`, `status`) VALUES
  ('INV-2026-0001', 2, 'qris', 69000.00, 'paid');

INSERT INTO `transaction_items` (`transaction_id`, `product_id`, `quantity`, `unit_price`, `subtotal`) VALUES
  (1, 1, 2, 22000.00, 0),
  (1, 3, 1, 25000.00, 0);

-- Transaksi #2
INSERT INTO `transactions` (`invoice_no`, `cashier_id`, `payment_method`, `paid_amount`, `status`) VALUES
  ('INV-2026-0002', 2, 'cash', 100000.00, 'paid');

INSERT INTO `transaction_items` (`transaction_id`, `product_id`, `quantity`, `unit_price`, `subtotal`) VALUES
  (2, 2, 1, 28000.00, 0),
  (2, 4, 1, 32000.00, 0);

-- =====================================================================
-- 4. SELECT (Verifikasi Trigger & Laporan Penjualan)
-- =====================================================================

-- Cek stok produk setelah otomatis berkurang oleh trigger
SELECT `sku`, `name`, `price`, `stock` FROM `products` ORDER BY `id`;

-- Cek riwayat mutasi stok yang dibuat otomatis oleh trigger
SELECT sl.`id`, p.`name` AS `product`, sl.`change_qty`, sl.`note`, sl.`created_at`
FROM `stock_logs` sl
JOIN `products` p ON p.`id` = sl.`product_id`
ORDER BY sl.`id`;

-- Ringkasan transaksi lengkap
SELECT
  t.`invoice_no`,
  u.`name` AS `cashier`,
  t.`payment_method`,
  t.`total_amount`,
  t.`paid_amount`,
  (t.`paid_amount` - t.`total_amount`) AS `change_amount`,
  t.`status`
FROM `transactions` t
JOIN `users` u ON u.`id` = t.`cashier_id`
ORDER BY t.`id`;
