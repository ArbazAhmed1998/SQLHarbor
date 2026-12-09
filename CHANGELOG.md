# Changelog

## 0.1.11

- Autocomplete loads faster after opening a database: table names are available right after the table list, columns of a table are read when you type its name and a dot, and the big column list loads last.
- The object tree reads routines, triggers and events in one query instead of three (about half the time on a remote server).

## 0.1.10

- Opening a database is faster: tables and views show as soon as their list arrives (about half the wait on a database with 1,000 tables); procedures, functions, triggers and events fill in behind them.
- Autocomplete data for the database loads after the tree and shares its requests instead of repeating them.
- Sorting a result by a column is faster (about 3x for numbers); big SQL imports no longer rescan text for every line that starts with a D.

## 0.1.9

- Tested on more servers: the database tests now run in CI against MySQL 5.7, 8.0, 8.4 and 9 and MariaDB 10.11 and 11.4. The README lists what is covered.
- MariaDB: Backup Database As SQL Dump and Copy Database no longer write structure without any row data (MariaDB reports no generation expression as NULL).
- MariaDB: the Table Designer shows column defaults and ON UPDATE correctly (they were quoted twice), and MariaDB 11.4 tables no longer show every column as having its own charset.
- The status bar no longer puts "MySQL" in front of a MariaDB version.
- MariaDB 10.11 and MySQL before 5.7.20: backups with a single transaction work (the isolation level variable has another name there).
- MySQL 5.7: a timestamp or datetime default of CURRENT_TIMESTAMP is read as the function, not as the text.

## 0.1.8

- Table Designer: a Binary? checkbox for text columns (CHAR, VARCHAR, TEXT, ENUM, SET). It sets or clears the _bin collation of the column's charset, so comparisons become case and accent sensitive; existing binary columns show it ticked.
- Duplicate Table: new With foreign keys option (on by default). The copy gets the original's foreign keys with the same ON DELETE / ON UPDATE rules, added after the data is copied; a key that refers to the table itself points at the copy, and a key with a column you did not copy is left out.

## 0.1.7

- Autocomplete knows over 200 MySQL functions with their signature and a short description (DATE_FORMAT(date, format)); accepting one fills in the arguments as tab stops.
- More keywords (ON DUPLICATE KEY, LATERAL, window frames, stored-program words, ...).
- Suggestions are ordered by where you are: tables first after FROM or JOIN, columns first after SELECT, WHERE, ON and ORDER BY, keywords at the start of a statement.

## 0.1.6

- A welcome page replaces the blank window when no connection is open: New connection, Import from SQLyog, your saved connections (click one to open its dialog) and a few tips.
- The Connect dialog no longer opens by itself at startup or after the last connection is closed (Ctrl+M still opens it).

## 0.1.5

- Export As: real Excel (.xlsx) files. Numbers, dates and times are stored as such (not text), the column names are bold and stay in view, and big tables stream to the file. One sheet holds at most 1,048,575 rows; the file says so if the result is longer.
- Export As: new Fixed-length text format.
- The old "Excel XML" export is gone (it made Excel warn about the file format).

## 0.1.4

- Query history is now saved per connection and comes back after a restart (Preferences > Remember query history). Statements that contain a password are never saved.
- The History tab is a list: newest first, with time, database, duration and any error. Search it, show errors only, or double-click a statement to put it in the editor.

## 0.1.3

- Import connections from SQLyog: Import… in the connection dialog now also reads `sqlyog.ini` (host, user, port, database, SSH, SSL, compression, keep-alive). Passwords are not imported. HTTP-tunnel connections are skipped.

## 0.1.2

- ClickHouse and AWS SSM tunnels are marked "coming soon" in the connection dialog and cannot be chosen for new connections. Saved connections that already use them keep working.

## 0.1.1

- Status bar no longer labels ClickHouse servers as MySQL.

## 0.1.0 (unreleased)

First public-preview line, started from the private MyYog 1.1.10 code base.

- Desktop SQL client for MySQL and MariaDB: query editor, object browser, editable results grid, table designer, import/export, backup/restore, transactions.
- SSH and SSL tunnels (ClickHouse and AWS SSM tunnels are coming soon).
- New design with light and dark themes.
- Renamed to SQLHarbor, MIT licence, no telemetry.
- Hardening: file access limited to files you pick or drop, external links limited to http(s), sandboxed window, owner-only connections file, SSL warnings in the connection dialog.
- Crash log file, an error page instead of a blank window, Help > About and Open Logs Folder.
