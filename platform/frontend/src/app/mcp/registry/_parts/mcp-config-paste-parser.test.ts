import { describe, expect, it } from "vitest";
import { parseMcpConfigPaste } from "./mcp-config-paste-parser";

describe("parseMcpConfigPaste", () => {
  describe("non-JSON input", () => {
    it("returns 'none' for empty string", () => {
      expect(parseMcpConfigPaste("")).toEqual({ detected: "none" });
    });

    it("returns 'none' for newline-separated args (existing UX path)", () => {
      expect(parseMcpConfigPaste("--verbose\n--port 3000")).toEqual({
        detected: "none",
      });
    });

    it("returns 'none' for invalid JSON", () => {
      expect(parseMcpConfigPaste("{ unclosed")).toEqual({ detected: "none" });
    });

    it("ignores leading/trailing whitespace", () => {
      const r = parseMcpConfigPaste('   ["a","b"]   ');
      expect(r.detected).toBe("json-array");
      expect(r.arguments).toBe("a\nb");
    });
  });

  describe("plain JSON array", () => {
    it("parses simple arg array", () => {
      const r = parseMcpConfigPaste('["--verbose", "--port", "3000"]');
      expect(r.detected).toBe("json-array");
      expect(r.arguments).toBe("--verbose\n--port\n3000");
    });

    it("rejects mixed-type arrays", () => {
      expect(parseMcpConfigPaste("[1, 2, 3]").detected).toBe("none");
    });
  });

  describe("Claude Desktop / Cursor format (mcpServers)", () => {
    it("hydrates command, args, env, transportType for stdio server", () => {
      const json = JSON.stringify({
        mcpServers: {
          filesystem: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
            env: { DEBUG: "1", LOG_LEVEL: "info" },
          },
        },
      });
      const r = parseMcpConfigPaste(json);
      expect(r.detected).toBe("mcp-servers");
      expect(r.name).toBe("filesystem");
      expect(r.command).toBe("npx");
      expect(r.arguments).toBe("-y\n@modelcontextprotocol/server-filesystem\n/tmp");
      expect(r.environment).toEqual([
        { name: "DEBUG", value: "1" },
        { name: "LOG_LEVEL", value: "info" },
      ]);
      expect(r.transportType).toBe("stdio");
    });

    it("picks first server when multiple are defined", () => {
      const json = JSON.stringify({
        mcpServers: {
          alpha: { command: "node", args: ["a.js"] },
          beta: { command: "python", args: ["b.py"] },
        },
      });
      const r = parseMcpConfigPaste(json);
      expect(r.name).toBe("alpha");
      expect(r.command).toBe("node");
    });

    it("handles non-string env values by coercion", () => {
      const r = parseMcpConfigPaste(
        JSON.stringify({
          mcpServers: {
            x: { command: "c", env: { PORT: 8080, FLAG: true } },
          },
        }),
      );
      expect(r.environment).toEqual([
        { name: "PORT", value: "8080" },
        { name: "FLAG", value: "true" },
      ]);
    });
  });

  describe("VS Code / GitHub Copilot format (servers wrapper)", () => {
    it("hydrates url, headers, transportType=streamable-http for http type", () => {
      const json = JSON.stringify({
        servers: {
          github: {
            type: "http",
            url: "https://api.githubcopilot.com/mcp",
            headers: { Authorization: "Bearer ${input:gh-token}" },
          },
        },
      });
      const r = parseMcpConfigPaste(json);
      expect(r.detected).toBe("servers");
      expect(r.name).toBe("github");
      expect(r.transportType).toBe("streamable-http");
      expect(r.url).toBe("https://api.githubcopilot.com/mcp");
      expect(r.headers).toEqual([
        { name: "Authorization", value: "Bearer ${input:gh-token}" },
      ]);
    });

    it("recognizes sse and streamable-http aliases", () => {
      const sse = parseMcpConfigPaste(
        JSON.stringify({
          servers: { x: { type: "sse", url: "https://x.example/sse" } },
        }),
      );
      expect(sse.transportType).toBe("streamable-http");

      const stream = parseMcpConfigPaste(
        JSON.stringify({
          servers: {
            x: { type: "streamable-http", url: "https://x.example/mcp" },
          },
        }),
      );
      expect(stream.transportType).toBe("streamable-http");
    });

    it("infers streamable-http when type missing but url is https", () => {
      const r = parseMcpConfigPaste(
        JSON.stringify({
          servers: { x: { url: "https://x.example/mcp" } },
        }),
      );
      expect(r.transportType).toBe("streamable-http");
      expect(r.url).toBe("https://x.example/mcp");
    });
  });

  describe("single-server (no wrapper key)", () => {
    it("hydrates stdio fields from bare object", () => {
      const r = parseMcpConfigPaste(
        JSON.stringify({ command: "node", args: ["server.js"] }),
      );
      expect(r.detected).toBe("single-server");
      expect(r.command).toBe("node");
      expect(r.arguments).toBe("server.js");
      expect(r.transportType).toBe("stdio");
    });

    it("hydrates http fields from bare object", () => {
      const r = parseMcpConfigPaste(
        JSON.stringify({ type: "http", url: "https://x.example/mcp" }),
      );
      expect(r.detected).toBe("single-server");
      expect(r.transportType).toBe("streamable-http");
      expect(r.url).toBe("https://x.example/mcp");
    });

    it("returns 'none' for unrelated JSON objects", () => {
      expect(parseMcpConfigPaste('{"unrelated": true}').detected).toBe("none");
    });
  });

  describe("robustness", () => {
    it("ignores extra fields without throwing", () => {
      const r = parseMcpConfigPaste(
        JSON.stringify({
          mcpServers: {
            x: {
              command: "c",
              args: ["a"],
              autoRestart: true,
              metadata: { weight: 1 },
            },
          },
        }),
      );
      expect(r.command).toBe("c");
    });

    it("handles empty mcpServers map", () => {
      expect(
        parseMcpConfigPaste(JSON.stringify({ mcpServers: {} })).detected,
      ).toBe("none");
    });

    it("skips non-string args entries", () => {
      const r = parseMcpConfigPaste(
        JSON.stringify({
          mcpServers: { x: { command: "c", args: ["a", 1, "b"] } },
        }),
      );
      expect(r.arguments).toBe("a\nb");
    });
  });
});
