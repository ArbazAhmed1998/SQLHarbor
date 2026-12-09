# SQLHarbor

A fast, keyboard-friendly desktop client for **MySQL and MariaDB** (5.7 to 9.x; see [Supported servers](#supported-servers)). ClickHouse is coming soon. Free and open source (MIT), no telemetry, no account.

- Query editor with autocomplete, formatting and multiple result sets
- Object browser, editable results grid, table designer, indexes and foreign keys
- Import and export (CSV, Excel .xlsx, fixed-length text, JSON, HTML, XML, SQL), backup and restore, copy databases between servers
- SSH and SSL tunnels (ClickHouse and AWS SSM tunnels are **coming soon**)
- Switching from SQLyog: Import… in the connection dialog reads your `sqlyog.ini` (in `%APPDATA%\SQLyog`); passwords are not imported
- Query history that survives restarts, searchable, with one-click reuse
- Light and dark themes, saved connections encrypted with your operating system's key store

> Status: pre-release (0.x). Windows is the tested platform; Linux builds are produced but lightly tested; macOS is not supported yet.

![Query editor with autocomplete and a results grid](docs/screenshots/query-light.png)

<details>
<summary>More screenshots</summary>

![Table designer](docs/screenshots/table-designer.png)

![Dark theme](docs/screenshots/query-dark.png)

</details>

(Screenshots use a small made-up demo database.)

## Install

Download the installer from the [Releases page](https://github.com/ArbazAhmed1998/SQLHarbor/releases).

- **Windows:** run `sqlharbor-<version>-setup.exe`. The installer is not code-signed yet, so Windows SmartScreen may show "Windows protected your PC". Click **More info**, then **Run anyway**. To check the download first, compare its hash with the one in `SHA256SUMS.txt` on the release page: `Get-FileHash .\sqlharbor-<version>-setup.exe` in PowerShell.
- **Linux (lightly tested):** `chmod +x sqlharbor-<version>.AppImage && ./sqlharbor-<version>.AppImage`, or `sudo dpkg -i sqlharbor_<version>_amd64.deb`. Check the hash with `sha256sum -c SHA256SUMS.txt --ignore-missing`.
- **Updates:** there is no auto-update yet; download the new installer and run it over the old one. Your saved connections are kept.

## Run (from source)

```bash
npm install
npm run dev        # development
npm run build:win  # Windows installer: dist/sqlharbor-<version>-setup.exe
```

## Tests

```bash
npm test            # unit tests
npm run test:db     # needs MYSQL_TEST_PORT / MYSQL_TEST_PW (and the vars below)
# needs a MySQL server; certs dir must contain ca.pem, client-cert.pem, client-key.pem for the SSL part
MYSQL_TEST_PORT=3307 MYSQL_TEST_PW=rootpw MYSQL_TEST_CERTS=/path/to/certs node src/main/db.test.ts
# optional SSH tunnel part: sshHost:sshPort:user:password:mysqlHostAsSeenFromSsh
MYSQL_TEST_SSH=127.0.0.1:2222:tunnel:tunnelpw:sqlharbor-mysql ...
node src/renderer/src/gridFormat.test.ts
```

## Keyboard shortcuts

The shortcuts follow long-standing conventions of desktop SQL clients (F9 to run, F12 to format, Ctrl+M for a new connection), so they should feel familiar.

| Key | Action |
| --- | --- |
| F9 / Ctrl+F9 / Shift+F9 | Execute current / selected / all queries |
| F12 / Ctrl+F12 / Shift+F12 | Format current / selected / all queries |
| F5 | Refresh Object Browser |
| F11 | Show Table Data |
| Ctrl+M | New connection |
| Ctrl+T | New query tab |
| Ctrl+W, Ctrl+F4 | Disconnect |
| Ctrl+PgUp / Ctrl+PgDn | Previous / next connection |
| Ctrl+Shift+U / L | Upper / lower case selection |
| Ctrl+Shift+C / R | Comment / uncomment selection |
| Ctrl+Shift+1 / 2 / 3 | Hide object browser / results / editor |
| Ctrl+F, Ctrl+H, Ctrl+G | Find, replace, go to line |
| Ctrl+L | Result in text view |
| F2 / Enter / typing | Edit cell (grid) |
| Insert / Del | Add row / delete selected rows (grid) |
| Ctrl+S | Save grid changes |
| Ctrl+C / Ctrl+A | Copy cell or selected rows / select all rows (grid) |
| F4 / F6 | Create / alter the object selected in the Object Browser (table designer, view, routine, trigger, event, database) |
| F7 / F10 | Manage indexes / relationships (foreign keys) |
| F2 / Del / Shift+Del | Rename / drop / truncate (Object Browser focused) |
| Ctrl+D | Create database |
| Ctrl+Alt+R / Ctrl+Alt+T | Reorder columns / table diagnostics |
| Alt+Shift+I / U / D / S | INSERT / UPDATE / DELETE / SELECT template for the selected table |
| Ctrl+Alt+C | Export table data as CSV, JSON, HTML, XML, Excel XML, SQL |
| Ctrl+Shift+E | Export all rows of the current result |
| Ctrl+Alt+E | Backup database / tables as SQL dump |
| Ctrl+Shift+Q | Execute SQL script (restore a dump) |
| Ctrl+Shift+Alt+S | Create schema for database in HTML |
| Ctrl+Shift+I / Ctrl+Shift+H | Info tab / History tab |
| Ctrl+O / Ctrl+S | Open / save a .sql file (or drag & drop .sql files onto the window) |
| Ctrl+Shift+M | Import CSV data into the selected table |
| Ctrl+U / Ctrl+Alt+F | User manager / flush |
| Ctrl+Shift+T / Ctrl+Shift+F | Insert SQL template / add query to favorites |
| Ctrl+Shift+S / Ctrl+Shift+O / Ctrl+Shift+X | Save session / open session / end session |

Processlist, status and variables, Copy Database/Table(s) To Different Host, and Preferences
(dark theme, fonts, autocomplete, Switch F5 and F9, restore session) are in the Tools / Database /
Table menus.

Saved connections live in `%APPDATA%/SQLHarbor/connections.json`; passwords are encrypted with the OS key store (Electron `safeStorage`).

## Supported servers

SQLHarbor runs its database test suite (connect, query, edit, designer, export, backup and restore, copy, users) on these servers; the table says how each one is covered.

| Server | Coverage |
| --- | --- |
| MySQL 8.4 | Every change, in CI |
| MySQL 8.0 | Every change, in CI. Also used by hand against Amazon RDS / Aurora MySQL 8.0 through SSH and AWS SSM tunnels (connect, browse, query) |
| MySQL 9.x | Every change, in CI (latest 9 release) |
| MySQL 5.7 | Every change, in CI. End of life, so no new 5.7-specific work is planned |
| MariaDB 10.11 and 11.4 | Every change, in CI |
| Percona Server, TiDB, other MySQL-compatible servers | Not tested. They may work |

The Windows installer is the tested platform. Things the automated tests do not reach: native file dialogs, the tunnels (SSH, AWS SSM) against real servers, and Linux builds.

## Known limits

- **Coming soon, not usable yet:** ClickHouse connections and AWS SSM tunnels are visible in the connection dialog but disabled for new connections.
- **Big results:** a plain `SELECT` gets an automatic `LIMIT 1000` (the "Limit rows" box turns it off or changes it). Even without it, a result is read only up to 1,000,000 rows or about 250 MB of text; the rest is not fetched.
- **Not code-signed:** Windows SmartScreen shows "unknown publisher" on the installer. There is no auto-update yet; install new versions by hand.
- **SQLyog import:** passwords are not imported (SQLyog's own encoding is not read), and connections that use HTTP tunnelling are skipped.
- **Servers:** only MySQL 5.7 to 9.x and MariaDB 10.11 and 11.4 are tested (see above). MySQL 5.7 is end of life.
- **Platforms:** Windows is the tested platform; Linux builds are lightly tested; there is no macOS build.
- **No telemetry:** nothing is sent anywhere, which also means crashes are not reported to us. Logs are in `%APPDATA%\SQLHarbor\logs\sqlharbor.log`; please attach it to bug reports (remove anything private first).

## Platforms

Windows: tested. Linux (AppImage, deb): built but lightly tested. macOS: not supported yet (the build is not signed or tested).

## Licence

MIT, see `LICENSE`. Third-party licences are listed in `THIRD_PARTY_NOTICES.md`.

## Releasing (maintainers)

1. Update `CHANGELOG.md` and the version in `package.json`.
2. Push a tag: `git tag v0.1.0 && git push origin v0.1.0`.
3. The **Release** workflow builds the Windows installer and the Linux AppImage and deb, adds SHA-256 checksums, and creates a **draft** GitHub release. Read it, then publish.

The Windows installer is **not code-signed yet**, so Windows SmartScreen will say "unknown publisher" (More info > Run anyway). Signing (SignPath Foundation for open source, or Azure Trusted Signing) is added in the `windows` job of `.github/workflows/release.yml`. Auto-update is planned after signing.
