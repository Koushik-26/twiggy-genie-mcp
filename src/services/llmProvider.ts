import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { getEnv } from "../config/env.js";

export function getLanguageModel(): {
  model: LanguageModel;
  provider: string;
  modelId: string;
} {
  const env = getEnv();
  const provider = env.LLM_PROVIDER;
  const modelId = env.LLM_MODEL;

  switch (provider) {
    case "google": {
      if (!env.GOOGLE_GENERATIVE_AI_API_KEY) {
        throw new Error(
          "GOOGLE_GENERATIVE_AI_API_KEY is required when LLM_PROVIDER=google."
        );
      }
      const google = createGoogleGenerativeAI({
        apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
      });
      return { model: google(modelId), provider, modelId };
    }
    case "groq": {
      if (!env.GROQ_API_KEY) {
        throw new Error("GROQ_API_KEY is required when LLM_PROVIDER=groq.");
      }
      const groq = createGroq({ apiKey: env.GROQ_API_KEY });
      return { model: groq(modelId), provider, modelId };
    }
    case "openai": {
      if (!env.OPENAI_API_KEY) {
        throw new Error("OPENAI_API_KEY is required when LLM_PROVIDER=openai.");
      }
      const openai = createOpenAI({ apiKey: env.OPENAI_API_KEY });
      return { model: openai(modelId), provider, modelId };
    }
    case "openrouter": {
      if (!env.OPENROUTER_API_KEY) {
        throw new Error(
          "OPENROUTER_API_KEY is required when LLM_PROVIDER=openrouter."
        );
      }
      const openrouter = createOpenAI({
        apiKey: env.OPENROUTER_API_KEY,
        baseURL: "https://openrouter.ai/api/v1",
      });
      return { model: openrouter(modelId), provider, modelId };
    }
  }
}
