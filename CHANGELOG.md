# Changelog

## 0.1.1

- Dual ESM and CommonJS builds (`import` and `require` both work).
- Added repository, homepage and issue links.

## 0.1.0

- First release.
- Checks npm (v1-v3), pnpm (v5, v6, v9), yarn (classic and berry) and bun lockfiles.
- Options: `--days`, `--allow`, `--direct-only`, `--lockfile`, `--registry`, `--format`, `--warn`, `--no-cache`.
- Config via `freshgate.config.json` or `package.json`.
- Reads `.npmrc` for scoped registries and auth tokens.
- Suggests the newest older version in the same major.
