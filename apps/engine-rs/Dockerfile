# The SiteSurveyor engine: one Rust binary, no Python and no GDAL.
#
#   docker build -t sitesurveyor-engine apps/engine-rs
#   docker run -p 8642:8642 -e ENGINE_API_TOKEN=... -v sitesurveyor-state:/state sitesurveyor-engine
#
# The workspace lives at /state: mount a volume there or a deploy loses the
# folders, the outputs and the settings a project saved.

FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY data ./data
COPY src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim AS runtime
RUN useradd --create-home --uid 10001 engine
COPY --from=build /src/target/release/sitesurveyor-engine /usr/local/bin/sitesurveyor-engine
RUN mkdir -p /state && chown engine:engine /state
USER engine
ENV ENGINE_STATE_DIR=/state \
    ENGINE_PORT=8642 \
    RUST_LOG=info
VOLUME ["/state"]
EXPOSE 8642
ENTRYPOINT ["/usr/local/bin/sitesurveyor-engine"]
