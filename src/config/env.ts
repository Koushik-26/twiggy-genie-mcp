import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PORT: z.coerce.number().int().positive().default(3000),
  ORDER_TIME_SCALE: z.coerce.number().positive().default(1),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  LLM_PROVIDER: z.enum(["google", "openai", "groq", "openrouter"]).default("google"),
  LLM_MODEL: z.string().trim().min(1).default("gemini-3.5-flash-lite"),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) return cachedEnv;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join(", ");
    throw new Error(`Invalid environment configuration (${missing})`);
  }
  cachedEnv = parsed.data;
  return cachedEnv;
}
