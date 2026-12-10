import { describe, expect, it } from 'bun:test';
import type { McpConnectionFile } from '../../mcp/server.js';
import { onlookMcpServers } from './mcp.js';

const connection: McpConnectionFile = {
  url: 'http://127.0.0.1:47820/mcp',
  tokenUrl: 'http://127.0.0.1:47820/mcp/secret-token',
  token: 'secret-token',
  port: 47820,
  pid: 42,
};

describe('onlookMcpServers', () => {
  it('offers nothing when this launch runs no outside-agent server', () => {
    expect(onlookMcpServers(undefined)).toEqual([]);
  });

  it('hands the agent the token URL with no header to carry it', () => {
    expect(onlookMcpServers(connection)).toEqual([
      { name: 'onlook', type: 'http', url: connection.tokenUrl, headers: [] },
    ]);
  });
});
