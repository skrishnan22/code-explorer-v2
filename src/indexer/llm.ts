import fs from "node:fs/promises";
import path from "node:path";

import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { SharedV3ProviderOptions, JSONObject } from "@ai-sdk/provider";
import { generateObject, generateText, type Schema } from "ai";

export interface LlmPrompt {
  system: string;
  user: string;
}

export interface LlmConfig {
  apiKey?: string;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  envPath?: string;
  includeReasoning?: boolean;
}

interface ResolvedLlmConfig {
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  temperature: number;
  includeReasoning?: boolean;
}

const DEFAULT_MODEL = "anthropic/claude-3.5-sonnet";
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_TEMPERATURE = 0.2;

let cachedEnv: Record<string, string> | null = null;
let cachedEnvPath: string | null = null;

function parseEnv(text: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }
    if (key.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

async function loadEnvFile(envPath: string): Promise<Record<string, string>> {
  if (cachedEnv && cachedEnvPath === envPath) {
    return cachedEnv;
  }

  try {
    const raw = await fs.readFile(envPath, "utf8");
    cachedEnv = parseEnv(raw);
    cachedEnvPath = envPath;
    return cachedEnv;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new Error(`Missing config/.env at ${envPath}`);
    }
    throw err;
  }
}

function parseNumber(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return parsed;
}

async function resolveConfig(config: LlmConfig): Promise<ResolvedLlmConfig> {
  const envPath =
    config.envPath ?? path.resolve(process.cwd(), "config", ".env");
  const env = await loadEnvFile(envPath);

  const apiKey = config.apiKey ?? env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENROUTER_API_KEY in config/.env");
  }

  const model = config.model ?? env.OPENROUTER_MODEL ?? DEFAULT_MODEL;

  const maxOutputTokens =
    config.maxOutputTokens ??
    parseNumber(env.OPENROUTER_MAX_OUTPUT_TOKENS) ??
    DEFAULT_MAX_OUTPUT_TOKENS;

  const temperature =
    config.temperature ??
    parseNumber(env.OPENROUTER_TEMPERATURE) ??
    DEFAULT_TEMPERATURE;

  const includeReasoning = config.includeReasoning;

  return { apiKey, model, maxOutputTokens, temperature, includeReasoning };
}

let cachedRouter: {
  apiKey: string;
  client: ReturnType<typeof createOpenRouter>;
} | null = null;

function getOpenRouterClient(
  apiKey: string,
): ReturnType<typeof createOpenRouter> {
  if (cachedRouter && cachedRouter.apiKey === apiKey) {
    return cachedRouter.client;
  }
  const client = createOpenRouter({ apiKey });
  cachedRouter = { apiKey, client };
  return client;
}

export async function callLlm(
  prompt: LlmPrompt,
  config: LlmConfig = {},
): Promise<string> {
  const resolved = await resolveConfig(config);
  const openrouter = getOpenRouterClient(resolved.apiKey);
  const providerOptions = buildProviderOptions(resolved);

  const result = await generateText({
    model: openrouter.chat(resolved.model),
    system: prompt.system,
    prompt: prompt.user,
    temperature: resolved.temperature,
    maxOutputTokens: resolved.maxOutputTokens,
    providerOptions,
  });
  const extracted = extractTextResult(result);
  if (!extracted.text) {
    if (extracted.hasReasoning) {
      throw new Error(
        'OpenRouter returned reasoning only (no assistant text). Disable reasoning or use a non-reasoning model.',
      );
    }
    throw new Error('OpenRouter response contained no text content.');
  }

  return extracted.text;
}

export async function callLlmObject<T>(
  prompt: LlmPrompt,
  schema: Schema<T>,
  config: LlmConfig = {},
): Promise<T> {
  const resolved = await resolveConfig(config);
  const openrouter = getOpenRouterClient(resolved.apiKey);
  const providerOptions = buildProviderOptions(resolved);

  const result = await generateObject({
    model: openrouter.chat(resolved.model),
    system: prompt.system,
    prompt: prompt.user,
    temperature: resolved.temperature,
    maxOutputTokens: resolved.maxOutputTokens,
    schema,
    output: "object",
    providerOptions,
  });

  return result.object;
}

type ContentPart = { type?: string; text?: string };

function collectContentParts(value: unknown): ContentPart[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((part) => typeof part === 'object' && part !== null) as ContentPart[];
}

function extractTextResult(result: unknown): { text: string | null; hasReasoning: boolean } {
  if (result && typeof result === 'object' && 'text' in result) {
    const direct = (result as { text?: unknown }).text;
    if (typeof direct === 'string' && direct.trim().length > 0) {
      return { text: direct, hasReasoning: false };
    }
  }

  const root = result as {
    content?: unknown;
    steps?: Array<{ content?: unknown }>;
  } | null;

  const parts = collectContentParts(root?.content);
  const stepParts = (root?.steps ?? []).flatMap((step) => collectContentParts(step.content));
  const allParts = parts.concat(stepParts);

  const text = allParts
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('')
    .trim();

  const hasReasoning = allParts.some((part) => part.type === 'reasoning');

  return { text: text.length > 0 ? text : null, hasReasoning };
}

function buildProviderOptions(resolved: ResolvedLlmConfig): SharedV3ProviderOptions | undefined {
  if (resolved.includeReasoning === undefined) {
    return undefined;
  }
  const openrouter: JSONObject = {
    include_reasoning: resolved.includeReasoning,
  };
  return { openrouter };
}
