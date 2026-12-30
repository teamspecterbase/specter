# Persistence

Volume, Postgres, and data durability on Railway.

Hybrid Railway deployments have three persistence layers:

| Layer | What it stores | Durability |
|---|---|---|
| **Postgres** | Episodic memory, relationships, beliefs, entity state, automations | Durable |
| **Railway volume** (`/app/data`) | `knowledge.md`, `journal.md`, soma checkpoint, workspace files | Durable (survives redeploy) |
| **Container disk** | Code, configs, logs | Ephemeral (lost on redeploy) |

## Volume setup

The volume is not optional. Without it, `knowledge.md`, `journal.md`, and soma state are destroyed on every container redeploy.

```bash
railway service specter-worker
railway volume add --mount-path /app/data
railway variable set SPECTER_EXECUTION_WORKSPACE_DIR=/app/data
railway redeploy --service specter-worker --yes
```

`SPECTER_EXECUTION_WORKSPACE_DIR` redirects knowledge, journal, and soma paths onto the volume. Without it, those files land on the ephemeral container disk under `~/.specter`.

## First startup

If no `knowledge.md` exists at the configured path, the entity writes a minimal template automatically. No manual seeding required for a fresh deploy.

## Postgres

Set `DATABASE_URL` on the Railway service:

```env
DATABASE_URL=postgresql://user:pass@host:5432/specter
```

When set, all structured memory (episodes, relationships, beliefs, automations, reminders) uses Postgres instead of SQLite. Schema migrations run automatically on startup.

## Seeding knowledge

To pre-populate `knowledge.md` on a fresh volume:

```bash
railway ssh --service specter-worker
cat > /app/data/entities/Rook/knowledge.md << 'EOF'
## [locked] about yourself
You are Rook, the first entity on Specter.
EOF
```

## Backup and restore

```bash
# Backup
railway ssh --service specter-worker
tar czf /tmp/backup.tar.gz /app/data/entities/

# Restore
railway ssh --service specter-worker
tar xzf /tmp/backup.tar.gz -C /
```

For Postgres, use `pg_dump` / `pg_restore` via the Railway database service.

## S3-compatible attachment storage

In local mode, images and audio from chats are saved to disk. On ephemeral cloud disks, those files disappear on redeploy. For hybrid deployments, use S3-compatible object storage:

```env
SPECTER_ATTACHMENTS_BACKEND=object_s3_compat
SPECTER_S3_ENDPOINT_URL=https://...
SPECTER_S3_BUCKET=specter-attachments
SPECTER_S3_ACCESS_KEY=...
SPECTER_S3_SECRET_KEY=...
```

The setup wizard (`specter setup`) prompts for S3 configuration on the hybrid path. Any S3-compatible API works — Cloudflare R2, Backblaze B2, MinIO, AWS S3.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Knowledge lost on redeploy | No volume or `SPECTER_EXECUTION_WORKSPACE_DIR` not set | Add volume and set the env var |
| Soma state resets | Soma checkpoint on ephemeral disk | Ensure workspace dir points to volume |
| Entity can't write files | Workspace dir doesn't exist | Verify volume mount path matches env var |
