/**
 * Smart-paste parser for MCP server config JSON snippets shared by public
 * catalogs (Claude Desktop, Cursor, VS Code, Copilot, Continue, etc.).
 *
 * Goal: when a user pastes any of the common MCP config JSON shapes into a
 * form input, detect the shape and return a normalized `HydrationPayload`
 * that the form can apply across Command / Arguments / Environment /
 * Transport / URL / Headers in one shot.
 */

export type DetectedFormat =
  | "json-array" // ["--verbose", "--port", "3000"]
  | "mcp-servers" // {"mcpServers": {"<name>": {"command": ..., "args": ...}}}
  | "servers" // {"servers": {"<name>": {"type": "http", "url": ..., "headers": ...}}}
  | "single-server" // {"command": ..., "args": ...} or {"type": "http", "url": ...}
  | "none";

export type TransportType = "stdio" | "streamable-http";

export interface HydrationPayload {
  detected: DetectedFormat;
  /** Suggested server name from the JSON key, if any. */
  name?: string;
  command?: string;
  /** Arguments serialized one-per-line, ready to drop into a textarea. */
  arguments?: string;
  environment?: Array<{ name: string; value: string }>;
  transportType?: TransportType;
  /** HTTP transport URL for remote MCP servers. */
  url?: string;
  /** HTTP transport headers for remote MCP servers. */
  headers?: Array<{ name: string; value: string }>;
}

/**
 * Parse pasted text as an MCP config snippet.
 *
 * Returns `{ detected: "none" }` if the input is not recognizable JSON,
 * or is JSON that doesn't match any supported MCP config shape. Callers
 * should fall through to the default paste behavior in that case.
 */
export function parseMcpConfigPaste(raw: string): HydrationPayload {
  const trimmed = raw.trim();
  if (!trimmed) return { detected: "none" };

  // Cheap precheck: only attempt JSON.parse on something that looks
  // structurally like JSON. Keeps newline-separated args paste behavior
  // untouched.
  const first = trimmed[0];
  if (first !== "{" && first !== "[") return { detected: "none" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { detected: "none" };
  }

  // Case 1 — plain JSON array of args.
  if (Array.isArray(parsed)) {
    if (!parsed.every((v) => typeof v === "string")) {
      return { detected: "none" };
    }
    return {
      detected: "json-array",
      arguments: parsed.join("\n"),
    };
  }

  if (!isPlainObject(parsed)) return { detected: "none" };

  // Case 2 — Claude Desktop / Cursor format: { "mcpServers": { "<name>": {...} } }.
  if (
    "mcpServers" in parsed &&
    isPlainObject((parsed as Record<string, unknown>).mcpServers)
  ) {
    const entry = pickFirstServer(
      (parsed as Record<string, unknown>).mcpServers as Record<string, unknown>,
    );
    if (entry) {
      return {
        ...normalizeServerEntry(entry.value),
        detected: "mcp-servers",
        name: entry.name,
      };
    }
  }

  // Case 3 — VS Code / GitHub Copilot format: { "servers": { "<name>": {...} } }.
  if (
    "servers" in parsed &&
    isPlainObject((parsed as Record<string, unknown>).servers)
  ) {
    const entry = pickFirstServer(
      (parsed as Record<string, unknown>).servers as Record<string, unknown>,
    );
    if (entry) {
      return {
        ...normalizeServerEntry(entry.value),
        detected: "servers",
        name: entry.name,
      };
    }
  }

  // Case 4 — single server object pasted directly (no wrapper key).
  const direct = normalizeServerEntry(parsed);
  if (
    direct.command !== undefined ||
    direct.url !== undefined ||
    direct.arguments !== undefined ||
    direct.environment !== undefined
  ) {
    return { ...direct, detected: "single-server" };
  }

  return { detected: "none" };
}

// ===== internal helpers =====

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function pickFirstServer(
  map: Record<string, unknown>,
): { name: string; value: unknown } | null {
  for (const [name, value] of Object.entries(map)) {
    if (isPlainObject(value)) return { name, value };
  }
  return null;
}

/**
 * Normalize a single server-config object. Tolerates both:
 *   - stdio shape: { command, args, env }
 *   - HTTP shape: { type: "http" | "sse" | "streamable-http", url, headers }
 *
 * Unknown fields are ignored; we never throw on partial input.
 */
function normalizeServerEntry(value: unknown): Omit<HydrationPayload, "detected" | "name"> {
  if (!isPlainObject(value)) return {};
  const out: Omit<HydrationPayload, "detected" | "name"> = {};

  // Transport-type detection.
  const explicitType =
    typeof value.type === "string" ? value.type.toLowerCase() : undefined;
  if (
    explicitType === "http" ||
    explicitType === "https" ||
    explicitType === "sse" ||
    explicitType === "streamable-http" ||
    explicitType === "streamablehttp"
  ) {
    out.transportType = "streamable-http";
  } else if (
    typeof value.url === "string" &&
    (value.url.startsWith("http://") || value.url.startsWith("https://"))
  ) {
    out.transportType = "streamable-http";
  } else if (typeof value.command === "string" || Array.isArray(value.args)) {
    out.transportType = "stdio";
  }

  // stdio fields.
  if (typeof value.command === "string" && value.command.trim()) {
    out.command = value.command;
  }
  if (Array.isArray(value.args)) {
    const strArgs = value.args.filter((a): a is string => typeof a === "string");
    if (strArgs.length > 0) out.arguments = strArgs.join("\n");
  }
  const envVars = readEnvObject(value.env);
  if (envVars && envVars.length > 0) out.environment = envVars;

  // HTTP transport fields.
  if (typeof value.url === "string" && value.url.trim()) {
    out.url = value.url;
  }
  const headerPairs = readEnvObject(value.headers);
  if (headerPairs && headerPairs.length > 0) out.headers = headerPairs;

  return out;
}

function readEnvObject(
  v: unknown,
): Array<{ name: string; value: string }> | null {
  if (!isPlainObject(v)) return null;
  const out: Array<{ name: string; value: string }> = [];
  for (const [name, value] of Object.entries(v)) {
    if (typeof value === "string") {
      out.push({ name, value });
    } else if (typeof value === "number" || typeof value === "boolean") {
      out.push({ name, value: String(value) });
    }
  }
  return out;
}
