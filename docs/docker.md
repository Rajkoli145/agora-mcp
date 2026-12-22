# Docker packaging

Build and smoke-test using the commands in [testing](testing.md). The multi-stage
image contains compiled code and production dependencies, runs as non-root
`node`, and speaks MCP over stdio. It has no HTTP port. The `.dockerignore`
allowlist excludes `.env`, keys, runtime data, Git history, and planning originals.

## Runtime state

The default database is `/app/data/agora.sqlite`. Mount persistent storage there.
Losing the database loses approvals and duplicate-protection records. Never bake
credentials, `.env`, or a live database into the image.

For an optional live run on macOS/Linux, stop the host MCP server first. From
the project directory, with the existing data and credential paths:

```sh
docker run --rm -i --init \
  --user "$(id -u):$(id -g)" \
  --env-file .env \
  --env AGORA_DATA_DIR=/app/data \
  --env GOOGLE_APPLICATION_CREDENTIALS=/run/secrets/google-service-account.json \
  --mount "type=bind,source=$PWD/data,target=/app/data" \
  --mount "type=bind,source=$PWD/credentials/agora-service-account.json,target=/run/secrets/google-service-account.json,readonly" \
  agora-mcp:demo
```

This waits for an MCP client. In host configuration, use `docker` as the command
and equivalent arguments with absolute host paths. Use `-i`, not `-t`, for MCP.

Human approval commands need `-it`, the same environment and mounts, and the
command override `node scripts/approve-preview.mjs PREVIEW_ID` or
`node scripts/approve-digest.mjs DIGEST_ID`. They only record local approvals.
Environment-provided settings work without an `.env` file inside the image.
Matching host UID/GID permits access to owner-only bind-mounted files; verify
filesystem permissions for your platform.

## Worker limits

Run only one write worker on one machine against the database. Do not run host
and container writers concurrently. Locks now record execution context and refuse
to reclaim unknown/foreign-context PIDs. Distributed locking and
cross-container failover are not supported. After a crash or unknown outcome,
preserve the database and investigate before changing execution environments.
These limits also apply to shared network volumes.

Build/smoke verification is tracked in [validation](validation.md). A Dockerfile
alone does not prove successful container execution.
