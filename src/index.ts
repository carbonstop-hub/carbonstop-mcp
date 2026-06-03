#!/usr/bin/env node
import { createHash } from "crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { load } from "./config.js";
import { Client } from "./client.js";
import { schemas, descriptions, toolRoutes } from "./tools.js";
import { Version } from "./version.js";

const config = load();

if (!config.apiKey) {
  console.error("[carbonstop-mcp] CARBONSTOP_API_KEY is required");
  process.exit(2);
}

const server = new McpServer({
  name: "carbonstop-mcp",
  version: Version,
});

const client = new Client(config);

function textContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorContent(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

for (const [name, schema] of Object.entries(schemas)) {
  if (!schema) continue;

  server.registerTool(
    name,
    {
      description: descriptions[name] || "",
      inputSchema: schema,
    },
    async (args: any) => {
      const route = toolRoutes[name];
      if (!route) {
        return errorContent(`Unknown tool: ${name}`);
      }

      try {
        const query: Record<string, string> = {};
        for (const [paramName, argKey] of Object.entries(route.params)) {
          if (args[argKey] !== undefined && args[argKey] !== null) {
            query[paramName] = String(args[argKey]);
          }
        }

        let status: number;
        let body: string;

        if (route.method === "POST") {
          const body_params: any = { ...args };

          // search_factors: support array of names, search concurrently, dedup
          if (name === "search_factors") {
            const names = Array.isArray(body_params.name) ? body_params.name : [body_params.name];
            const lang = body_params.lang || "zh";
            const allRows: any[] = [];
            const seen = new Set<string>();

            for (const n of names) {
              const signStr = "openclaw_ccdb" + (n || "");
              const sign = createHash("md5").update(signStr).digest("hex");
              const { status: s, body: b } = await client.post(route.path, { name: n, sign, lang });
              if (s >= 200 && s < 300) {
                try {
                  const data = JSON.parse(b);
                  if (data.code === 200 && data.rows) {
                    for (const row of data.rows) {
                      const key = row.id || `${row.name}|${row.cValue}|${row.unit}|${row.countries}`;
                      if (!seen.has(key)) {
                        seen.add(key);
                        allRows.push(row);
                      }
                    }
                  }
                } catch {}
              }
            }

            return textContent(JSON.stringify({ total: allRows.length, rows: allRows }, null, 2));
          }

          const result = await client.post(route.path, body_params);
          status = result.status;
          body = result.body;
        } else {
          const result = await client.get(route.path, query);
          status = result.status;
          body = result.body;
        }

        if (status < 200 || status >= 300) {
          return errorContent(`HTTP ${status}\n${body}`);
        }

        try {
          const parsed = JSON.parse(body);
          return textContent(JSON.stringify(parsed, null, 2));
        } catch {
          return textContent(body);
        }
      } catch (err) {
        return errorContent(
          `Error: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  );
}

const transport = new StdioServerTransport();
await server.connect(transport);
