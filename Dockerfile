FROM rust:1.98-bookworm AS build
WORKDIR /src
COPY backend/ backend/
COPY public/covers.webp public/covers.webp
COPY server/example.json server/example.json
RUN cargo build --locked --release --manifest-path backend/Cargo.toml

FROM debian:bookworm-slim
WORKDIR /app
RUN mkdir data && chown 1000:1000 data
COPY --from=build /src/backend/target/release/sidequest /usr/local/bin/sidequest
COPY dist/ ./dist/
ENV HOST=0.0.0.0
USER 1000:1000
CMD ["sidequest"]
