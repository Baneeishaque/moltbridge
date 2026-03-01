#!/bin/bash

# Port from .env or default
PORT=3040

echo "=== 1. API Health Check ==="
curl -s http://localhost:$PORT/health | jq .

echo -e "\n\n=== 2. MCP Server: Health Check ==="
echo '{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "moltbridge_health", "arguments": {}}}' | npm run mcp 2>/dev/null

echo -e "\n\n=== 3. MCP Server: Tools List ==="
# Note: Real discovery requires a signed request which the MCP server handles internally if configured.
# Here we just show the tool definition or a simple call.
echo '{"jsonrpc": "2.0", "id": 2, "method": "tools/list"}' | npm run mcp 2>/dev/null | jq .
