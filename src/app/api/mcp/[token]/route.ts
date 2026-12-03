import { mcpResponse } from "@/lib/mcp/server";

/** Claude connector (MCP) with the key in the address, for apps that only take a URL. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  return mcpResponse(request, (await params).token);
}

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  return mcpResponse(request, (await params).token);
}
