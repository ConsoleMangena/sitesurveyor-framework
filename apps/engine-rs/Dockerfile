# The SiteSurveyor engine: one Rust binary, no Python and no GDAL.
#
# The build context is the repository root, because the COPY lines below reach
# into apps/engine-rs: build it as `docker build -f apps/engine-rs/Dockerfile .`
# from the root, which is also what CI and the image publish do.
#
#   docker build -f apps/engine-rs/Dockerfile -t sitesurveyor-engine .
#   docker run -p 8642:8642 -e ENGINE_API_TOKEN=... -v sitesurveyor-state:/state sitesurveyor-engine
#
# The workspace lives at /state: mount a volume there or the container loses the
# folders, the outputs and the settings a project saved. There is deliberately
# no VOLUME instruction — the caller mounts the directory (`docker run -v`, or
# the desktop shell's own `-v`), and a baked-in default would only add a second,
# empty store.

FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY apps/engine-rs/Cargo.toml apps/engine-rs/Cargo.lock ./
COPY apps/engine-rs/data ./data
COPY apps/engine-rs/src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim AS runtime
COPY --from=build /src/target/release/sitesurveyor-engine /usr/local/bin/sitesurveyor-engine
# Runs as root so the mounted volume is writable whatever owns it on the host — a
# state directory the desktop shell created, or a named volume Docker made
# root-owned. The engine's own boundary is ENGINE_API_TOKEN and the state
# directory, not the uid.
RUN mkdir -p /state
ENV ENGINE_STATE_DIR=/state
ENV ENGINE_PORT=8642
# The shell publishes 8642 to a loopback host port, and the daemon's port
# proxy reaches the container on its eth0 address — a loopback-only bind
ENV ENGINE_BIND=0.0.0.0
ENV RUST_LOG=info
EXPOSE 8642
ENTRYPOINT ["/usr/local/bin/sitesurveyor-engine"]
