# foundry-cloud-bridge

Gate (server side, `gate/`) and bridge (cloud side, `bin/foundry`, `lib/`) for driving a Foundry world from Claude
Code cloud sessions as a dedicated GM user. See README.md.

- **Public repo.** No hostnames, world names, user ids, tokens or campaign content in it. The Foundry URL comes
  from `FOUNDRY_URL`, set on the cloud environment.
- **Never handle the Claude GM password, and never print or log the token or the Foundry session cookie.** The
  token reaches the server only via the environment proxy (or `FOUNDRY_GATE_TOKEN` outside the cloud).
- **No dependencies** besides Node 20+ and the preinstalled Playwright (loaded with `require`, so a global install
  works).
- **Test with `bash test/run.sh`** (stand-in Foundry, no network) before pushing. Sessions install this repo's
  `main` at start (`/opt/foundry-cloud-bridge`), so a broken `main` breaks every Foundry session.
- **The gate runs on the owner's server.** A change there only takes effect when the owner updates it (gate/README.md,
  "Updating"). Keep `secrets.json` backwards compatible.
