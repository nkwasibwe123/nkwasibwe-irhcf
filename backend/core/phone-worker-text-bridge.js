"use strict";

const MAX_TASK_BYTES = 12000;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_POLL_MS = 2000;

function createPhoneWorkerTextGenerator({ pool, timeoutMs = DEFAULT_TIMEOUT_MS, pollIntervalMs = DEFAULT_POLL_MS, clock = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A database pool is required.");
  return async function generateText(messages, options = {}) {
    const ownerUserId = Number(options.ownerUserId);
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) {
      throw Object.assign(new Error("Phone-worker AI requests require an authenticated owner."), { code: "PHONE_WORKER_OWNER_REQUIRED" });
    }
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 16) {
      throw Object.assign(new Error("Phone-worker request must contain 1-16 messages."), { code: "PHONE_WORKER_INVALID_MESSAGES" });
    }
    const safeMessages = messages.map(message => ({
      role: ["system", "user", "assistant"].includes(message?.role) ? message.role : "user",
      content: String(message?.content ?? "").slice(0, 9000)
    }));
    const maxTokens = Math.max(64, Math.min(700, Math.trunc(Number(options.maxTokens) || 500)));
    const serialize = () => JSON.stringify({ kind: "chat_completion", messages: safeMessages, maxTokens });
    // Keep the system instruction and newest user request, trimming oldest
    // conversational turns first so a normal chat history fits the phone queue.
    while (Buffer.byteLength(serialize(), "utf8") > MAX_TASK_BYTES && safeMessages.length > 2) {
      const removable = safeMessages.findIndex((message, index) =>
        index > 0 && index < safeMessages.length - 1 && message.role !== "system"
      );
      if (removable < 0) break;
      safeMessages.splice(removable, 1);
    }
    if (Buffer.byteLength(serialize(), "utf8") > MAX_TASK_BYTES) {
      const systemMessage = safeMessages.find(message => message.role === "system");
      if (systemMessage) systemMessage.content = systemMessage.content.slice(0, 2500);
      const newest = safeMessages[safeMessages.length - 1];
      if (newest?.role === "user") newest.content = newest.content.slice(0, 7500);
    }
    const taskText = serialize();
    if (Buffer.byteLength(taskText, "utf8") > MAX_TASK_BYTES) {
      throw Object.assign(new Error("The current message exceeds the Android local AI queue limit; shorten the prompt and try again."), { code: "PHONE_WORKER_PROMPT_TOO_LARGE" });
    }
    const inserted = await pool.query(
      "INSERT INTO tasks(user_id,task,status,priority,max_attempts,metadata,progress_message) VALUES($1,$2,'WAITING_FOR_TOOL',1,3,$3::jsonb,'Queued for the account-owned Android local AI worker.') RETURNING id",
      [ownerUserId, taskText, JSON.stringify({ executionTarget: "android-local-worker", provider: "nkwasibwe-local", purpose: String(options.purpose || "general-chat").slice(0, 60), lifecycleId: String(options.lifecycleId || "").slice(0, 80), maxTokens })]
    );
    const taskId = inserted.rows?.[0]?.id;
    if (!taskId) throw Object.assign(new Error("Phone-worker task could not be queued."), { code: "PHONE_WORKER_QUEUE_FAILED" });
    const deadline = clock() + Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
    while (clock() < deadline) {
      const found = await pool.query("SELECT status,result,error FROM tasks WHERE id=$1 AND user_id=$2 LIMIT 1", [taskId, ownerUserId]);
      const task = found.rows?.[0];
      if (!task) throw Object.assign(new Error("Queued phone-worker task disappeared."), { code: "PHONE_WORKER_TASK_MISSING" });
      if (task.status === "COMPLETED") {
        const result = String(task.result || "").trim();
        if (!result) throw Object.assign(new Error("Phone worker completed without a result."), { code: "PHONE_WORKER_EMPTY_RESULT" });
        return { choices: [{ message: { role: "assistant", content: result } }] };
      }
      if (task.status === "FAILED" || task.status === "CANCELLED") {
        throw Object.assign(new Error(String(task.error || "Phone worker could not complete the task.").slice(0, 1000)), { code: "PHONE_WORKER_TASK_FAILED" });
      }
      await sleep(Math.min(Math.max(250, pollIntervalMs), Math.max(1, deadline - clock())));
    }
    throw Object.assign(new Error("Timed out waiting for the Android local AI worker; task remains queued or may still be running."), { code: "PHONE_WORKER_TIMEOUT", taskId });
  };
}

module.exports = { createPhoneWorkerTextGenerator };
