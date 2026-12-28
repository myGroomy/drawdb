<div align="center">
    <img width="64" alt="drawDB logo" src="./src/assets/icon-dark.png">
    <h1>drawDB</h1>
    <p>Database entity-relationship diagram (ERD) editor, live MySQL editor, SQL generator, and realtime collaboration workspace.</p>
    <p>
      <a href="https://drawdb-orcin.vercel.app"><strong>Live Demo</strong></a> ·
      <a href="https://github.com/myGroomy/drawdb">GitHub</a> ·
      <a href="./postgresql.migration.md">PostgreSQL Migration Plan</a>
    </p>
</div>

<h3 align="center"><img width="700" style="border-radius:5px;" alt="drawDB screenshot demo" src="drawdb.png"></h3>

## Features Added in This Fork

- **Live MySQL Editor (Default in Code Mode):** Write MySQL DDL directly alongside DBML with debounced live parsing (`@drawdb/node-sql-parser`), Monaco autocomplete/snippets, error markers, and `DELIMITER` / `TRIGGER` preservation.
- **Smart Auto-Layout:** Initial SQL pastes arrange tables left-to-right using Dagre (`@dagrejs/dagre`) based on foreign keys while keeping existing table positions stable during edits.
- **Interactive SQL Sandbox & Data Panel:** Execute queries directly in the browser via lazy-loaded AlaSQL (`/vendor/alasql.min.js`), filter `Tabel` / `Semua` output, export CSV, insert rows through the **Data** form tab, and watch target/trigger-affected tables glow on the canvas.
- **Supabase Integration:** Share diagrams (`?shareId=...`) via `public.shared_diagrams`, plus metadata schema (`public.diagrams`, `public.sql_execution_logs`) with RLS.
- **Realtime Multiplayer Presence:** Supabase Realtime cursors, click ripples, and Google Docs–style avatar badges in the header (anonymous animal names by default, or `localStorage.drawdb_user_name`).
- **Mobile Drawer UX:** Responsive slide-over sidebar with show/hide toggle and locked viewport bounce.

## Example Script

See [examples/kasir_pos.sql](./examples/kasir_pos.sql) for a complete POS (sistem kasir) MySQL 8 example with DDL, triggers, sample `INSERT`s, and report `SELECT`s.

## Local Development

```bash
git clone https://github.com/myGroomy/drawdb.git
cd drawdb
npm install
npm run dev
```

Create `.env.local` to enable Supabase sharing and realtime cursors:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
# Optional remote SQL execution API
# VITE_SQL_API_URL=https://your-sql-api.example.com
```

## Build & Deploy

```bash
npm run build
```

Production deploys automatically to Vercel from `main` at [drawdb-orcin.vercel.app](https://drawdb-orcin.vercel.app).
