import { env } from "../config/env.js";
import { provider } from "./generation.js";
import { miniLM } from "./minilm.js";
import { AppError } from "../shared/errors.js";
export const encoder = miniLM(env.MODEL_PATH);
export function generator(model: string) {
  const name =
    env.LLM_PROVIDER === "bot" ? model.toLowerCase() : env.LLM_PROVIDER;
  const vendor = name === "deepseek" ? "openrouter" : name;
  const config = {
    gemini: [env.GEMINI_API_KEY, env.GEMINI_MODEL ?? "gemini-flash-latest"],
    mistral: [env.MISTRAL_API_KEY, env.MISTRAL_MODEL ?? "mistral-small-latest"],
    openrouter: [
      env.OPENROUTER_API_KEY,
      env.OPENROUTER_MODEL ?? "deepseek/deepseek-r1:free",
    ],
  } as const;
  if (vendor !== "mistral" && vendor !== "openrouter" && vendor !== "gemini")
    throw new AppError("PROVIDER_UNAVAILABLE");
  const [key, id] = config[vendor];
  return provider(vendor, {
    key: key ?? "",
    model: id,
    timeout: env.LLM_TIMEOUT_MS,
    attempts: env.LLM_ATTEMPTS,
  });
}
