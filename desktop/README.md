# GCAN Factory Commander — Windows Desktop Shell

This is the first desktop-shell increment. It reuses the existing Next.js Factory control center at `/factory`; it does not create a second task queue, database, Worker, scheduler, or Bridge.

## Development on Windows

From the repository root:

```powershell
npm install
npm --prefix desktop install
npm --prefix desktop start
```

The desktop shell starts the existing Next.js app on `127.0.0.1:3100`, waits for `/factory` to respond, then opens it in a hardened Electron window.

## Security boundaries

- Renderer Node.js integration is disabled.
- Context isolation and Chromium sandbox are enabled.
- The preload exposes only platform/runtime version metadata.
- New windows are denied; HTTPS links are handed to the system browser.
- The desktop process starts and stops the local Next.js development server.
- The existing Factory API, SQLite queue, Bridge and Worker remain the source of truth.

## Current limitations

This is a development shell, not a distributable installer. Packaging, bundled production server/runtime, Bridge v1.4 lifecycle integration, health telemetry, and signed Windows installer are separate acceptance milestones. No claim is made that an EXE has been built or tested on Windows by this commit.
