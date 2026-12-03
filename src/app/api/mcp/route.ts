import { mcpResponse } from "@/lib/mcp/server";

/** Claude connector (MCP). Key in the Authorization header. */
export async function POST(request: Request) {
  return mcpResponse(request, null);
}

export async function GET(request: Request) {
  return mcpResponse(request, null);
}
