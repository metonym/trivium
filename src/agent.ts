import type { Format } from "./format.ts";

// The variables a coding agent sets (cli.md, Detecting an agent). Each
// tool keeps its own copy, since a package has no runtime dependencies.
const AGENT_ENV = [
  "AGENT",
  "AI_AGENT",
  "CLAUDECODE",
  "CODEX_CI",
  "CODEX_THREAD_ID",
] as const;

type Env = Readonly<Record<string, string | undefined>>;

// Empty or `0` is a person saying "not an agent" without unsetting it.
export function agentVariable(env: Env): string | undefined {
  return AGENT_ENV.find((name) => {
    const value = env[name];
    return value !== undefined && value !== "" && value !== "0";
  });
}

// The format when no flag names one: TRIVIUM_FORMAT, else `agent` for a
// coding agent, with a stderr line saying why, else `human`.
export function defaultFormat(
  env: Env,
  formats: readonly Format[],
): { format: Format; notice?: string } | { error: string } {
  const chosen = env.TRIVIUM_FORMAT;
  if (chosen !== undefined && chosen !== "") {
    const format = formats.find((f) => f === chosen);
    if (format === undefined) {
      return {
        error: `trivium: TRIVIUM_FORMAT takes ${formats.join(", ")}, not ${JSON.stringify(chosen)}`,
      };
    }
    return { format };
  }
  const agent = agentVariable(env);
  if (agent === undefined) return { format: "human" };
  return {
    format: "agent",
    notice: `trivium: ${agent} is set, so --format agent; pass --format or set TRIVIUM_FORMAT for another.`,
  };
}
