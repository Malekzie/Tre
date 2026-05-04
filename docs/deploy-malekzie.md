# Malekzie deploy automation

Automates: push to `prod` → GitHub Action builds multi-arch image → pushes `malekzie/trek:<version>` and `malekzie/trek:latest` → Watchtower on droplet polls Docker Hub and redeploys.

End-to-end latency: ~5–10 min (build ~3 min + Watchtower poll interval).

## One-time setup

### 1. GitHub repo secrets (malekzie/Tre)

Add these in `Settings → Secrets and variables → Actions`:

| Secret | Value |
|---|---|
| `DOCKERHUB_USERNAME` | `malekzie` (or whichever Docker Hub account owns the `malekzie/trek` repo) |
| `DOCKERHUB_TOKEN` | A Docker Hub access token with **Read & Write** scope on `malekzie/trek` |

Generate the token at <https://hub.docker.com/settings/security>.

### 2. Trigger first build

The new workflow ignores changes that only touch `.github/workflows/**`, so the very first run won't auto-trigger. Run it manually once:

1. Go to `Actions → Build & Push (malekzie/trek)`
2. Click **Run workflow** on the `prod` branch

Confirm `malekzie/trek:latest` and `malekzie/trek:3.0.13` appear at <https://hub.docker.com/r/malekzie/trek/tags>.

### 3. Add Watchtower to droplet `docker-compose.yml`

Append this service alongside the existing `app` service:

```yaml
services:
  app:
    image: malekzie/trek:latest
    # ...existing trek config...
    labels:
      - "com.centurylinklabs.watchtower.enable=true"

  watchtower:
    image: containrrr/watchtower
    container_name: watchtower
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    command:
      - --label-enable           # only watch containers with the label above
      - --cleanup                # remove old images after upgrade
      - --interval               # poll interval in seconds
      - "300"                    # 5 minutes
      - --include-restarting
    environment:
      - TZ=${TZ:-UTC}
      # Optional: ntfy/Slack/etc. notification of upgrades
      # - WATCHTOWER_NOTIFICATIONS=shoutrrr
      # - WATCHTOWER_NOTIFICATION_URL=ntfy://ntfy.sh/your-topic
```

Then on the droplet:

```bash
docker compose up -d
docker logs watchtower --follow   # confirm it picks up the trek container
```

### 4. Decommission the weekly cron

The Sunday `docker compose pull && up -d` cron is now redundant. Remove with `crontab -e`.

## Per-push flow (going forward)

1. Bump version in `client/package.json` and `server/package.json`
2. Commit + push to `prod` on either `origin` (GitLab) or `malekzie` (GitHub) — only `malekzie` triggers the GH Action
3. Watch the Action complete (~3 min)
4. Within ~5 min Watchtower pulls and restarts the container
5. Verify at <https://treks.live>

## Rollback

If a bad image ships:

```bash
# On droplet
docker pull malekzie/trek:3.0.12
docker tag malekzie/trek:3.0.12 malekzie/trek:latest-pinned
# Edit compose to use :latest-pinned, then up -d
```

Or pin to a specific version tag in compose instead of `:latest` and let Watchtower stop watching.

## Why not Action-driven SSH push?

Considered but rejected — would require an SSH deploy key as a GH secret and a static droplet IP. Watchtower's poll model means the droplet pulls instead of being pushed to, which is firewall-friendly and avoids credential plumbing.
