# Security

SQLHarbor is a desktop client that stores database connections. Please report security problems privately and do not open a public issue.

- Contact: use the repository's private "Report a vulnerability" form (GitHub Security tab) once the repository is public. Until then, open no public issue and write to the maintainers.
- We aim to answer within 7 days and to fix confirmed problems in the next release.

## What SQLHarbor does with your data

- Saved passwords, SSH passwords and key passphrases are encrypted with the operating system's key store (Electron `safeStorage`). If the OS cannot encrypt them, they are **not** saved.
- SQLHarbor sends **no telemetry** and makes no network connection except to the servers (and the SSH/AWS tunnels) you configure.
- Query results and connection details stay on your machine.
- The window can only read, write or open files you picked in a file dialog or dropped on it, only web links open in the browser, and the interface runs sandboxed.
- A log file (Help > Open Logs Folder) records crashes and error messages, never passwords or query text.

## Supported versions

Only the latest release receives security fixes while the project is pre-1.0.
