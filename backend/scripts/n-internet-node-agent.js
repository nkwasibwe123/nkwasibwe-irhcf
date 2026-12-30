"use strict";

// Minimal Linux service entrypoint. This process reports node health only;
// it deliberately has no route, firewall, NAT, or tunnel privileges.
const { createNInternetNodeAgent, readAgentConfig } = require("../core/n-internet-node-agent");

function runNodeAgent({ env = process.env, logger = console } = {}) {
  const config = readAgentConfig(env);
  const agent = createNInternetNodeAgent({ config });
  let stopping = false;

  const shutdown = signal => {
    if (stopping) return;
    stopping = true;
    agent.stop();
    logger.info("N-Internet node agent stopped", { signal, state: agent.status().state });
  };

  const onSigterm = () => shutdown("SIGTERM");
  const onSigint = () => shutdown("SIGINT");
  process.once("SIGTERM", onSigterm);
  process.once("SIGINT", onSigint);

  const started = agent.start();
  started.then(result => {
    logger.info("N-Internet node agent started", { state: result.state, nodeState: result.nodeState || null });
  }).catch(error => {
    logger.error("N-Internet node agent failed to start", { message: error.message });
    shutdown("startup_error");
    process.exitCode = 1;
  });

  return Object.freeze({
    stop: shutdown,
    status: agent.status
  });
}

if (require.main === module) {
  try {
    runNodeAgent();
  } catch (error) {
    console.error("N-Internet node agent configuration error:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { runNodeAgent };
