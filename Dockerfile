# ── Stage 1: Build Frontend ──────────────────────────────────────
# Node 24, not 22: apps/web/package-lock.json is produced by npm 11/12, and
# npm 10 (the one bundled with node:22-alpine) rejects it with
# "Missing: typescript@6.0.3 from lock file" even though the lock is correct.
# Pinning the image to the npm that wrote the lock keeps `npm ci` honest.
FROM node:24-alpine AS builder

WORKDIR /app

# Copy frontend package definitions for efficient caching
COPY apps/web/package.json apps/web/package-lock.json ./apps/web/

# Install exactly the locked dependency tree without running unnecessary native
# addon scripts (e.g. node-usb).
RUN cd apps/web && npm ci --ignore-scripts

# Copy frontend source code
COPY apps/web/ ./apps/web/

# Build arguments for Supabase & Solana integration.
# The Supabase project URL and key have no defaults: a build with neither must
# fail loudly rather than silently talking to someone else's project. Pass them
# with `--build-arg`, or through the `web` service in docker-compose.yml.
ARG VITE_SUPABASE_URL=
ARG VITE_SUPABASE_ANON_KEY=
ARG VITE_SOLANA_CLUSTER=devnet
ARG VITE_SOLANA_RPC_URL=https://api.devnet.solana.com
ARG VITE_SOLANA_USDC_MINT=4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU
ARG VITE_SOLANA_TREASURY_ADDRESS=
# The basemap may need a CARTO key, and the desktop shell needs the public
# origin for its auth bridge. Each is optional but has to be declared: a
# hosting platform passes a service's variables to a build only for the names
# the Dockerfile asks for, so a missing ARG silently ships a bundle without it.
# There is no VITE_ENGINE_URL: the Sandbox is a desktop screen whose engine runs
# in a local container, so the web bundle has no engine to point at.
ARG VITE_CARTO_API_KEY=
ARG VITE_PUBLIC_APP_URL=
ARG VITE_ENABLE_PLATFORM_ADMIN_SIGNUP=

ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL \
    VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY \
    VITE_SOLANA_CLUSTER=$VITE_SOLANA_CLUSTER \
    VITE_SOLANA_RPC_URL=$VITE_SOLANA_RPC_URL \
    VITE_SOLANA_USDC_MINT=$VITE_SOLANA_USDC_MINT \
    VITE_SOLANA_TREASURY_ADDRESS=$VITE_SOLANA_TREASURY_ADDRESS \
    VITE_CARTO_API_KEY=$VITE_CARTO_API_KEY \
    VITE_PUBLIC_APP_URL=$VITE_PUBLIC_APP_URL \
    VITE_ENABLE_PLATFORM_ADMIN_SIGNUP=$VITE_ENABLE_PLATFORM_ADMIN_SIGNUP

# Fail the build early when the Supabase configuration is missing. Vite would
# otherwise emit a bundle that throws at runtime on the first Supabase call.
RUN test -n "$VITE_SUPABASE_URL" || (echo "VITE_SUPABASE_URL build arg is required" >&2; exit 1)
RUN test -n "$VITE_SUPABASE_ANON_KEY" || (echo "VITE_SUPABASE_ANON_KEY build arg is required" >&2; exit 1)

# Build frontend production bundle
RUN cd apps/web && npm run build

# ── Stage 2: Production Web Server ──────────────────────────────
FROM nginx:alpine AS runner

# Copy custom Nginx SPA configuration
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Copy built static assets
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://localhost/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
