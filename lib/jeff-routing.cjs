"use strict";

const { selection } = require("./model-catalog.cjs");

function chooseModels(workflow, env = process.env) {
  const nvidia = "nvidia|" + (env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b");
  const openrouter = "openrouter|" + (env.OPENROUTER_CHAT_MODEL || "z-ai/glm-5.3-flash");
  const analysis = ["report", "plan", "eu_funding"].includes(workflow);
  const primary = analysis ? [nvidia, openrouter] : [openrouter, nvidia];
  const explabs = env.EXPLABS_MODEL ? ["explabs|" + env.EXPLABS_MODEL] : [];
  const backup = [
    "openrouter|" + (analysis ? "openai/gpt-oss-120b" : "openai/gpt-oss-20b"),
    "nvidia|nvidia/nemotron-3.5-lightning-30b-a3b",
    "openrouter|z-ai/glm-5.3-flash",
  ];
  return [...new Set([...primary, ...explabs, ...backup])].flatMap(id => {
    try {
      const candidate = selection(id, env);
      return candidate.key ? [candidate] : [];
    } catch {
      return [];
    }
  });
}

function estimateInput(messages) {
  return 3 + messages.reduce((total, message) =>
    total + 4 + Math.ceil(Buffer.byteLength(message.content, "utf8") / 3), 0);
}

function canFallback(status) {
  return [400, 401, 402, 403, 404, 408, 410, 413, 422, 429].includes(status) || status >= 500;
}

module.exports = { chooseModels, estimateInput, canFallback };
