# IRHCF isolated sandbox runner

This is a **separate service**, not part of the main Render web service. It requires a dedicated Linux VM with Docker Engine. Do not mount the host Docker socket into the main IRHCF application or run this beside production application secrets.

## Build

From the repository root:

```sh
docker build -f sandbox-runner/worker.Dockerfile -t irhcf-sandbox:latest .
docker build -f sandbox-runner/Dockerfile -t irhcf-sandbox-runner:latest sandbox-runner
```

## Run on a dedicated VM

Generate a long random bearer token and a separate high-entropy attestation secret (at least 32 characters). Configure `IRHCF_SANDBOX_RUNNER_TOKEN` on both services and `IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET` on both services. Set `IRHCF_SANDBOX_EXECUTION_ENABLED=true` on both ends only after explicit owner authorization; it defaults to false and the runner independently rejects requests while disabled. Keep both in a secret manager; never commit or reuse either secret. The runner signs the bounded result fields with HMAC-SHA256; the main app rejects missing, invalid or tampered attestations before recording evidence. The health endpoint reports ready only when both secrets are present, explicit execution enablement is true, the Docker daemon answers `docker info`, and the configured worker image is already present (`docker image inspect`). The runner repeats this probe before accepting each authenticated execution request. A running HTTP process without a usable engine and image is reported as not ready. Build the worker image on the dedicated host before starting the API service, and run the service with access to that host's Docker Engine socket. The runner container includes the Docker CLI but does not start its own daemon; it will remain unready if the mounted engine or worker image is missing:

```sh
docker run -d --name irhcf-sandbox-runner --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -e IRHCF_SANDBOX_RUNNER_TOKEN="$IRHCF_SANDBOX_RUNNER_TOKEN" \
  -e IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET="$IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET" \
  -e IRHCF_SANDBOX_EXECUTION_ENABLED="$IRHCF_SANDBOX_EXECUTION_ENABLED" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  irhcf-sandbox-runner:latest
```

Place it behind a TLS reverse proxy or private network. Do not expose port 8080 directly to the public internet. Configure the main app's `IRHCF_SANDBOX_RUNNER_URL=https://<private-or-TLS-host>`, `IRHCF_SANDBOX_RUNNER_TOKEN` and `IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET` in its secret environment settings. Keep execution disabled unless the owner explicitly authorizes a tested zero-cost runner.

## Security model and limitations

- The runner authenticates requests, validates a strict command allowlist and file names, and limits request/file size and execution duration.
- Every job runs in a fresh Docker container with `--network=none`, memory/CPU/PID limits, read-only root filesystem, a writable bind mount restricted to that run's unique disposable host-temp directory, dropped Linux capabilities, non-root UID, no-new-privileges, and a bounded tmpfs. The runner removes the temporary directory after the container exits.
- This is hardened container isolation, **not a microVM**. The service has access to the Docker daemon and therefore must be on a dedicated, patched host with no unrelated workloads or credentials. A compromised runner API can abuse that daemon; treat it as a high-trust boundary.
- The worker image includes Node.js/npm and Python/pytest, but it does not install arbitrary project dependencies. Package-based builds may fail until dependencies are supplied through a reviewed, prebuilt offline image or an explicitly approved dependency cache. Do not enable unrestricted network access for generated code.
- The runner returns bounded logs and exit status; it does not yet collect a complete build artifact tree or expose a live preview. Those require a separate authenticated artifact/preview service.
- The service is not deployed by this repository change. A dedicated host, TLS/private routing, secret configuration, image build, and authenticated live smoke test are still required before claiming production isolation.
