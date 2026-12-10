import { mcpConnection } from '../../mcp/connection.js';
import type { McpConnectionFile } from '../../mcp/server.js';

/** ACP's HTTP MCP server: the client names it and the agent connects to it. */
export interface AcpHttpMcpServer {
  name: string;
  /** OpenCode 2.4.5 ignores an HTTP entry without it: the server is never contacted. */
  type: 'http';
  url: string;
  headers: { name: string; value: string }[];
}

/**
 * Onlook's outside-agent server speaks Streamable HTTP, and ACP agents advertise whether they
 * accept that. The token rides in the URL's path, so there is no header to carry and nothing
 * here to log.
 */
export function onlookMcpServers(connection: McpConnectionFile | undefined = mcpConnection()): AcpHttpMcpServer[] {
  if (connection === undefined) return [];
  return [{ name: 'onlook', type: 'http', url: connection.tokenUrl, headers: [] }];
}
