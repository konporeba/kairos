# Throwaway Debian test environment that mirrors the Raspberry Pi (Debian) for the backup script.
# Talks to the host's Docker through the mounted socket; nothing is installed on the Mac.
FROM docker:cli AS dockercli

FROM node:22-bookworm-slim
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
RUN apt-get update \
  && apt-get install -y --no-install-recommends age rclone shellcheck postgresql-client ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g supabase@3.6.0
