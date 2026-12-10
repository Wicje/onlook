import type { McpConnectionFile } from './server.js';

let running: McpConnectionFile | undefined;

/** The outside-agent server this launch started, if any; the agent backends read it to join. */
export function rememberMcpConnection(connection: McpConnectionFile): void {
  running = connection;
}

export function mcpConnection(): McpConnectionFile | undefined {
  return running;
}
