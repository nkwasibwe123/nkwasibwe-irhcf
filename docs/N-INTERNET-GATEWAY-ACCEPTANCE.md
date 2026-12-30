# N-Internet physical gateway acceptance

This checklist is a release gate, not proof that a gateway is already connected.
No command in this document should be run on a device until its owner approves the
device, network, and any possible data usage. Do not enable forwarding, NAT, a
public relay, or a paid backhaul as part of a diagnostic test.

## 1. Required device and upstream facts

Record before installation:

- Gateway make/model and hardware revision.
- Operating system and kernel version.
- Supported Ethernet, Wi-Fi, cellular, fixed-wireless, and/or satellite interfaces.
- Radio bands and regulatory domain for wireless interfaces.
- Actual upstream provider and service type.
- Whether the uplink is explicitly owner-authorized and whether it can incur charges.
- Power source, expected uptime, and recovery behavior after power loss.
- Local subnet and intended client population.
- Whether the gateway is behind carrier-grade NAT or a restrictive firewall.

A software node heartbeat is not evidence of an Internet uplink or packet forwarding.

## 2. Safe preflight gates

Before any data-plane change:

1. Confirm the device is owner-approved and its enrollment credential is active.
2. Confirm the node's WireGuard public key is correct; keep its private key on-device.
3. Confirm the server endpoint and DNS resolver are valid and independently reachable.
4. Confirm the selected backhaul is explicitly authorized. Unknown or paid cost must fail closed.
5. Confirm the firewall policy is default-deny and management access is restricted.
6. Confirm no public open proxy, open recursive DNS resolver, or unrestricted VPN exit can be exposed.
7. Confirm rollback access is available locally if the tunnel or route fails.
8. Confirm persistent storage and system time are healthy.

Do not infer success from configuration flags, a node heartbeat, or a generated peer plan.

## 3. Data-plane acceptance tests

Only after the preflight gates pass and the owner authorizes a maintenance window:

- Verify the WireGuard interface and peer handshake using the platform's native tools.
- Verify peer identity, allowed IPs, route table, firewall rules, and NAT policy.
- Verify that only owner-approved client subnets can use the gateway.
- Verify DNS resolution through the intended resolver and block unintended DNS leakage.
- Verify MTU and path-MTU behavior without silently fragmenting or dropping traffic.
- Verify forwarding is disabled by default and enabled only for the approved client scope.
- Verify revocation removes the peer from the active data plane, not merely from the control-plane registry.
- Verify reboot and service restart restore only the approved configuration.
- Verify a failed health check returns to a safe state without opening a fallback route.

Capture before/after configuration snapshots and redact all private keys, tokens, and credentials.

## 4. Performance measurement

Measure from a wired gateway client and at least one wireless client. Record timestamp,
client type, gateway, uplink, test server, test duration, and whether the test may
consume metered data.

Collect repeated samples for:

- Download and upload throughput (Mbps).
- Median and p95 round-trip time (ms).
- Jitter (ms).
- Packet loss (%).
- DNS lookup time (ms).
- MTU/path-MTU outcome.
- Time to recover after uplink loss and restoration.
- Data consumed by the test.

Use the same test endpoints and conditions for comparisons. Do not sum link capacities
and report the sum as achieved client throughput. Do not claim 6G capability without
compatible 6G radio hardware, spectrum, coverage, and provider service.

## 5. Offline and failover acceptance

- With upstream intentionally disconnected in an approved test, confirm cached content
  is served only when its integrity and TTL remain valid.
- Confirm cache misses fail clearly and are not represented as Internet access.
- Confirm offline queue work is limited to approved idempotent operations.
- Confirm stale lease tokens cannot acknowledge work after reclaim.
- Confirm conflicting updates are held for explicit resolution.
- Restore upstream and verify bounded retries, duplicate protection, and reconciliation.
- Confirm one failed uplink cannot silently route through an unapproved or paid uplink.

## 6. Release criteria

N-Internet must not be called production-ready until all of the following are evidenced:

- Required CI passes on the exact release commit.
- Real gateway hardware and an authorized upstream are identified.
- Physical tunnel and packet-forwarding tests pass.
- Revocation, firewall, DNS, MTU, reboot, and rollback tests pass.
- Real throughput, latency, jitter, packet-loss, and recovery measurements are recorded.
- Cost authorization and provider terms are verified.
- No public relay or unauthorized carrier bypass is possible.
- Operational monitoring, incident response, and recovery ownership are assigned.

The current software foundation does not itself provide satellite service, cellular
service, a 6G radio, physical forwarding, or continuous power. Those require real
equipment, lawful network service, and end-to-end verification.
