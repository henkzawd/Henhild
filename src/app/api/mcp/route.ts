import { mcpResponse } from "@/lib/mcp/server";

// Prices for a new menu are looked up after the answer is sent.
export const maxDuration = 120;

/** Claude connector (MCP). Key in the Authorization header. */
export async function POST(request: Request) {
  return mcpResponse(request, null);
}

export async function GET(request: Request) {
  return mcpResponse(request, null);
}
