# The SiteSurveyor engine: one Rust binary, no Python and no GDAL.
#
# The build context is the repository root, because that is what a deploy
# uploads: Railway is pointed here with RAILWAY_DOCKERFILE_PATH, and a local
# build names this file explicitly.
#
#   docker build -f apps/engine-rs/Dockerfile -t sitesurveyor-engine .
#   docker run -p 8642:8642 -e ENGINE_API_TOKEN=... -v sitesurveyor-state:/state sitesurveyor-engine
#
# The workspace lives at /state: mount a volume there or a deploy loses the
# folders, the outputs and the settings a project saved. There is deliberately
# no VOLUME instruction — Railway rejects it in favour of its own volume, and
# `docker run -v` mounts the directory either way.

FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY apps/engine-rs/Cargo.toml apps/engine-rs/Cargo.lock ./
COPY apps/engine-rs/data ./data
COPY apps/engine-rs/src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim AS runtime
COPY --from=build /src/target/release/sitesurveyor-engine /usr/local/bin/sitesurveyor-engine
# Runs as root so the mounted volume is writable: Railway mounts it root-owned, and
# a one-user container cannot chown it from inside before starting. The engine's own
# boundary is ENGINE_API_TOKEN and the state directory, not the uid.
RUN mkdir -p /state
ENV ENGINE_STATE_DIR=/state
ENV ENGINE_PORT=8642
ENV RUST_LOG=info
EXPOSE 8642
ENTRYPOINT ["/usr/local/bin/sitesurveyor-engine"]
