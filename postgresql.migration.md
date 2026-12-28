# PostgreSQL / Supabase Production Migration Plan

**Repo:** `myGroomy/drawdb`  
**Target:** Adaptasi produksi menggunakan **PostgreSQL / Supabase** sambil tetap mempertahankan **konteks UI & penulisan sintaks MySQL**.  
**Tanggal:** 2026-12-28

---

## 1. Ringkasan Eksekutif & Realitas Teknis

Ya, menggunakan **PostgreSQL / Supabase** di produksi sangat relevan dan merupakan opsi yang kuat. Namun, perlu memisahkan **dua peran database** secara jelas:

1. **Application Database (Metadata & Persistence):** Menyimpan diagram, user/auth, riwayat skrip MySQL (`CREATE TABLE`, `INSERT`, `TRIGGER`), dan snapshot. **Sangat ideal di PostgreSQL / Supabase.**
2. **SQL Execution Engine (Runtime Sandbox):** Menjalankan query yang diketik pengguna di tombol **Run SQL / Jalankan SQL**.
   - Jika targetnya **100% kompatibilitas sintaks & perilaku MySQL** (termasuk `TRIGGER`, `DELIMITER`, `AUTO_INCREMENT`, fungsi MySQL), **PostgreSQL tidak bisa mengeksekusi sintaks MySQL secara native** tanpa translasi.
   - Karena itu, dokumen ini menyediakan rencana adaptasi yang **memanfaatkan ulang `fromMySQL` → Diagram IR → `toPostgres`** yang sudah ada di repo ini, serta opsi hybrid bila eksekusi runtime MySQL murni tetap dibutuhkan.

> **Penting untuk Produksi:** Middleware Vite saat ini di [vite.config.js](file:///home/bradley/project/dbdiagram/vite.config.js) (`/api/mysql/health` dan `/api/mysql/exec`) **hanya berjalan di `npm run dev`**. Untuk produksi (`vite build`), endpoint tersebut **wajib** dipindahkan ke backend API nyata (Node.js/Fastify/Express atau Supabase Edge Function).

---

## 2. Arsitektur Produksi yang Direkomendasikan

### Opsi A — Recommended untuk Supabase / PostgreSQL (Pure Postgres Backend)

Pengguna tetap mengetik **MySQL** di UI, lalu backend menerjemahkan DDL melalui IR `drawDB` (`fromMySQL` → `toPostgres`) untuk disimpan & dijalankan di schema sandbox PostgreSQL.

```mermaid
flowchart LR
    A["UI: MySQLEditor.jsx (Sintaks MySQL)"] -->|"POST /api/sql/exec"| B["Backend API (Node / Edge Function)"]
    B --> C["AST Parser (@drawdb/node-sql-parser)"]
    C -->|"DDL"| D["fromMySQL() -> toPostgres()"]
    C -->|"DML"| E["MySQL-to-PG Transpiler / Rewriter"]
    D --> F["PostgreSQL / Supabase (Isolated Schema)"]
    E --> F
    F -->|"Metadata, Diagram, History"| G["Supabase Tables + RLS"]
```

- **Kelebihan:** Cukup satu ekosistem database (Supabase/Postgres), biaya operasional rendah, auth + RLS bawaan.
- **Keterbatasan:** `TRIGGER`, `STORED PROCEDURE`, `DELIMITER`, dan beberapa fungsi spesifik MySQL **tidak bisa 100% ditranspilasi otomatis** ke PL/pgSQL.

### Opsi B — Hybrid (Supabase untuk App DB + MySQL 8 Worker untuk Eksekusi)

- **Supabase / PostgreSQL** menyimpan user, diagram, skrip SQL mentah, dan log eksekusi.
- **MySQL 8 Docker / Managed MySQL** tetap dipakai khusus sebagai sandbox eksekusi `/api/sql/exec`.
- **Kelebihan:** 100% kompatibilitas runtime MySQL (`TRIGGER`, `DELIMITER`, fungsi MySQL).
- **Keterbatasan:** Menambah 1 infrastruktur MySQL di produksi.

---

## 3. Skema Database PostgreSQL / Supabase (Metadata Aplikasi)

Jalankan skema ini di Supabase SQL Editor untuk menggantikan penyimpanan lokal-saja (`IndexedDB`/`dexie`) saat masuk produksi:

```sql
-- 1. Diagram & skrip MySQL (termasuk non-DDL seperti INSERT / TRIGGER)
CREATE TABLE public.diagrams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Untitled Diagram',
  source_dialect TEXT NOT NULL DEFAULT 'mysql',
  diagram_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  raw_mysql_script TEXT NOT NULL DEFAULT '',
  non_ddl_statements JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Riwayat eksekusi SQL sandbox
CREATE TABLE public.sql_execution_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  diagram_id UUID REFERENCES public.diagrams(id) ON DELETE CASCADE,
  engine TEXT NOT NULL, -- 'postgres' | 'mysql' | 'alasql'
  sql_input TEXT NOT NULL,
  status TEXT NOT NULL, -- 'ok' | 'rows' | 'error'
  duration_ms NUMERIC(10, 2),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Row Level Security (RLS)
ALTER TABLE public.diagrams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sql_execution_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own diagrams"
  ON public.diagrams FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE POLICY "Users view own execution logs"
  ON public.sql_execution_logs FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.diagrams d
      WHERE d.id = diagram_id AND d.owner_id = auth.uid()
    )
  );
```

---

## 4. Pemetaan Translasi Sintaks MySQL → PostgreSQL

| Konstruksi MySQL                        | Padanan PostgreSQL                                                                | Catatan / Risiko                                              |
| --------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `` `table_name` `` (backtick)           | `"table_name"` (double quote)                                                     | Translasi mudah & deterministik                               |
| `INT AUTO_INCREMENT PRIMARY KEY`        | `INT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`                                | Didukung di PG 10+ / Supabase                                 |
| `TINYINT(1)`                            | `BOOLEAN`                                                                         | Hati-hati jika dipakai sebagai angka kecil                    |
| `INT UNSIGNED` / `BIGINT UNSIGNED`      | `BIGINT` / `NUMERIC(20,0)` + `CHECK (col >= 0)`                                   | Postgres tidak punya tipe `UNSIGNED`                          |
| `DATETIME`                              | `TIMESTAMP` (atau `TIMESTAMPTZ`)                                                  | Normalisasi zona waktu                                        |
| `JSON`                                  | `JSONB`                                                                           | Performa index lebih baik di PG                               |
| `ENUM('a','b')`                         | `CREATE TYPE ... AS ENUM` atau `TEXT CHECK (col IN ('a','b'))`                    | `CHECK` lebih aman untuk migrasi berulang                     |
| `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4` | _(hapus)_                                                                         | Opsi storage khusus MySQL                                     |
| `COMMENT 'teks'` (inline kolom/tabel)   | `COMMENT ON COLUMN/TABLE ... IS 'teks';`                                          | Harus dipisah menjadi statement terpisah                      |
| `IFNULL(a, b)`                          | `COALESCE(a, b)`                                                                  | Translasi fungsi                                              |
| `NOW()` / `CURRENT_TIMESTAMP`           | `NOW()` / `CURRENT_TIMESTAMP`                                                     | Kompatibel                                                    |
| `CONCAT(a, b)`                          | `CONCAT(a, b)`                                                                    | Kompatibel                                                    |
| `ON UPDATE CURRENT_TIMESTAMP`           | `BEFORE UPDATE` trigger PL/pgSQL                                                  | Butuh generasi trigger otomatis di PG                         |
| `LIMIT offset, count`                   | `LIMIT count OFFSET offset`                                                       | Urutan argumen terbalik                                       |
| `DELIMITER // ... CREATE TRIGGER ...`   | `CREATE FUNCTION ... RETURNS TRIGGER ... $$ LANGUAGE plpgsql;` + `CREATE TRIGGER` | **Tidak disarankan** translasi otomatis penuh (risiko tinggi) |

---

## 5. Daftar Perubahan File & Kode

### File Baru yang Perlu Dibuat

1. **`server/src/mysqlToPostgres.js`** (atau module shared):
   - Re-use [fromMySQL](file:///home/bradley/project/dbdiagram/src/utils/importSQL/mysql.js) dan [toPostgres](file:///home/bradley/project/dbdiagram/src/utils/exportSQL/postgres.js) untuk konversi DDL.
   - Tambahkan rewriter ringan untuk DML (`backtick` → `"quote"`, `IFNULL` → `COALESCE`, `LIMIT offset, count` → `LIMIT count OFFSET offset`).
   - Deteksi statement yang tidak punya padanan otomatis (`CREATE TRIGGER`, `CREATE PROCEDURE`, `DELIMITER`) dan kembalikan warning terstruktur (atau teruskan ke worker MySQL jika memakai **Opsi B**).
2. **`server/index.js`** (Production API Bridge — pengganti middleware Vite):
   - `GET /api/sql/health` — mengembalikan `{ ok, engine: 'postgres' | 'mysql', version }`.
   - `POST /api/sql/exec` — menjalankan SQL pada schema sandbox terisolasi menggunakan `pg` (untuk Opsi A) atau `mysql2/promise` (untuk Opsi B).
   - Validasi ukuran payload, statement timeout (`SET statement_timeout = '3s'`), dan rate limiting.
3. **`.env.example`** (dokumentasi variabel produksi):
   - `VITE_SQL_API_URL` (base URL backend API produksi)
   - `DATABASE_URL` (PostgreSQL / Supabase connection string — hanya di backend, **jangan** di prefix `VITE_`)
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (khusus backend)

### File Existing yang Perlu Dimodifikasi

| File                                                                                                                                    | Perubahan                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [src/utils/mysql/runner.js](file:///home/bradley/project/dbdiagram/src/utils/mysql/runner.js)                                           | Ganti endpoint hardcoded `/api/mysql/*` menjadi `${import.meta.env.VITE_SQL_API_URL ?? ""}/api/sql/*` (dengan fallback `alasql` saat offline).                                                |
| [src/components/EditorSidePanel/MySQLEditor.jsx](file:///home/bradley/project/dbdiagram/src/components/EditorSidePanel/MySQLEditor.jsx) | Tampilkan badge engine dinamis (`PostgreSQL / Supabase` atau `MySQL Docker` atau `AlaSQL`) serta tampilkan peringatan jika statement khusus MySQL ditranslasikan/tidak didukung di target PG. |
| [vite.config.js](file:///home/bradley/project/dbdiagram/vite.config.js)                                                                 | Pertahankan bridge dev-only atau arahkan `server.proxy['/api/sql']` ke `server/index.js` agar dev dan prod memakai kontrak API yang sama.                                                     |
| [src/data/db.js](file:///home/bradley/project/dbdiagram/src/data/db.js)                                                                 | _(Opsional)_ Tambahkan sinkronisasi `diagrams` ke tabel Supabase `public.diagrams` agar data tidak hanya tersimpan di IndexedDB browser.                                                      |

---

## 6. Keamanan & Isolasi di Produksi

> [!CAUTION] > **Jangan pernah** menjalankan SQL mentah dari user langsung ke schema `public` database Supabase produksi Anda.

Wajib terapkan minimal pengamanan berikut:

1. **Isolasi Schema per Sesi / Diagram:** Buat schema sementara (mis. `sandbox_<uuid>`) untuk eksekusi user, dan hapus otomatis via cron/TTL.
2. **Role Database Terbatas:** Gunakan user Postgres khusus sandbox **tanpa** hak `SUPERUSER`, `CREATEDB`, `CREATEROLE`, dan tanpa akses ke schema `auth` atau `public`.
3. **Timeout & Resource Limit:** Set `statement_timeout = '3000'` (3 detik), `lock_timeout = '1000'`, dan batasi jumlah baris hasil (`LIMIT 100`).
4. **Kredensial Server-Side:** Jangan pernah menaruh `DATABASE_URL` atau `SERVICE_ROLE_KEY` di bundle frontend (`VITE_*`).

---

## 7. Roadmap Migrasi Bertahap

- [ ] **Tahap 1 — Pisahkan API Bridge dari Vite:** Buat `server/index.js` dengan kontrak `/api/sql/health` & `/api/sql/exec` yang mendukung koneksi `pg` maupun `mysql2`.
- [ ] **Tahap 2 — Setup Supabase Schema & Auth:** Jalankan DDL `public.diagrams` & `public.sql_execution_logs` beserta kebijakan RLS.
- [ ] **Tahap 3 — Integrasi Transpiler DDL:** Hubungkan `fromMySQL` → `toPostgres` pada endpoint backend dan uji kasus tipe data umum (`INT UNSIGNED`, `AUTO_INCREMENT`, `ENUM`, `FOREIGN KEY`, `INDEX`).
- [ ] **Tahap 4 — Hardening Sandbox:** Buat role database terbatas, isolasi schema `sandbox_<id>`, `statement_timeout`, dan rate limiting.
- [ ] **Tahap 5 — Update Frontend:** Hubungkan `runner.js` ke `VITE_SQL_API_URL`, update indikator engine di `MySQLEditor.jsx`, dan aktifkan sinkronisasi diagram ke Supabase.
- [ ] **Tahap 6 — Uji Produksi:** Verifikasi di staging menggunakan `vite build` + `server/index.js` sebelum rilis.
