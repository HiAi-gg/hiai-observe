# Release Process

Operational checklist for cutting a public OSS release of HiAi Observe.

## 1. Pre-release (local)

- [ ] All work for the release is merged to `main`
- [ ] `bun run hygiene` passes (0 violations)
- [ ] `bun run lint` passes (0 errors)
- [ ] `bun run typecheck` passes (0 errors)
- [ ] `bun run test` passes
- [ ] `cd frontend && bun run check && bun run test && bun run build` passes
- [ ] `cd packages/hiai-observe && bun run typecheck && bun run build` passes
- [ ] Versions are aligned across `package.json`, `frontend/package.json`, `packages/hiai-observe/package.json`, `plugin.json`, `server.json`, the manifests in `plugins/hiai-observe/`, `packages/hiai-observe/src/` and `docker-compose*.yml` (`tests/lib/release-versions.test.ts` checks this)
- [ ] `CHANGELOG.md` has an entry for the new version
- [ ] `git status` is clean

## 2. Cut the release (push + tag)

```bash
git checkout main
git pull --rebase origin main
git commit -m "release(observe): vX.Y.Z — <one-line summary>"
git tag -a vX.Y.Z -m "vX.Y.Z — <one-line summary>"
git push origin main
git push origin vX.Y.Z
```

## 3. Automated CI publishes

On a `v*` tag push:

| Workflow | Trigger | What it does |
|---|---|---|
| `.github/workflows/ci.yml` | push / PR to `main` | Lint, OSS hygiene, typecheck, SDK build, unit tests + coverage, E2E (`INTEGRATION=1`), frontend checks/tests/build, Docker healthcheck |
| `.github/workflows/publish.yml` | tag `v*` | Publishes `@hiai-gg/hiai-observe` to npm via **OIDC trusted publishing** (sigstore provenance, no `NPM_TOKEN` required) and creates the GitHub release |
| `.github/workflows/docker.yml` | push to `main` / tag `v*` | Builds and pushes multi-arch (`linux/amd64,linux/arm64`) container image to `ghcr.io/hiai-gg/hiai-observe` and Docker Hub `vgalibov/hiai-observe` |

After npm is available the publish workflow validates `server.json` and uses GitHub OIDC to publish the same version to the MCP Registry. The name must match `mcpName` in the npm package. Keep the publisher binary and its SHA-256 checksum in sync.

## 4. Post-release verification

- [ ] Verify the [Registry entry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.HiAi-gg%2Fhiai-observe/versions/latest) and run the published npm package with the `mcp` subcommand.
- [ ] Validate the plugin with `claude plugin validate --strict --profile directory plugins/hiai-observe` and install the Codex plugin in a clean profile.
- [ ] Check `npx skills add HiAi-gg/hiai-observe --list`. Verify public directory search separately.

### Container images

- [ ] Confirm `vgalibov/hiai-observe:X.Y.Z` pulls without signing in; Compose uses it by default

- [ ] Confirm `ghcr.io/hiai-gg/hiai-observe:X.Y.Z` and `:latest` appear at <https://github.com/HiAi-gg/hiai-observe/pkgs/container/hiai-observe>
- [ ] Verify the package visibility is **Public** in GitHub package settings

### npm

- [ ] Confirm `@hiai-gg/hiai-observe@X.Y.Z` is live at <https://www.npmjs.com/package/@hiai-gg/hiai-observe>
- [ ] Verify provenance attestation and README rendering on npmjs.com

### Self-hosted smoke test

```bash
docker compose pull
docker compose up -d
curl -fsS http://localhost:8001/api/health
```

## 5. Hotfix flow

1. Branch from the release tag: `git checkout -b hotfix/vX.Y.Z+1 vX.Y.Z`
2. Fix the bug and add a regression test
3. Update `CHANGELOG.md` and bump versions to `X.Y.Z+1`
4. Open a PR titled `hotfix(observe): vX.Y.Z+1 — <bug>`
5. After merge, tag and push using Section 2
