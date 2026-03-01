/**
 * MoltBridge MCP Server
 *
 * Exposes MoltBridge as a Model Context Protocol server so any
 * MCP-compatible assistant (Claude, ChatGPT, Gemini, etc.) can
 * query broker discovery natively.
 *
 * Tools exposed:
 *   - moltbridge_discover_broker: Find broker to reach a person
 *   - moltbridge_discover_capability: Find agents by capabilities
 *   - moltbridge_health: Check API status
 *   - moltbridge_pricing: Get current pricing
 *
 * Run with: pnpm mcp
 */

import { createApp } from '../app';
import { sign, getPublicKeyBase64url, base64urlEncode } from '../crypto/keys';

interface MCPToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
}

interface MCPRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: any;
}

interface MCPResponse {
  jsonrpc: '2.0';
  id: number | string;
  result?: any;
  error?: { code: number; message: string; data?: any };
}

// Tool definitions
const TOOLS: MCPToolDefinition[] = [
  {
    name: 'moltbridge_discover_broker',
    description: 'Find the best broker agent to reach a specific person or agent through MoltBridge\'s social graph. Returns ranked broker candidates with trust scores and path information.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Name or ID of the person/agent you want to reach',
        },
        max_hops: {
          type: 'number',
          description: 'Maximum path length (default: 4)',
        },
        max_results: {
          type: 'number',
          description: 'Maximum broker candidates to return (default: 3)',
        },
      },
      required: ['target'],
    },
  },
  {
    name: 'moltbridge_discover_capability',
    description: 'Find AI agents with specific capabilities on MoltBridge, ranked by trust and relevance. Useful for finding collaboration partners.',
    inputSchema: {
      type: 'object',
      properties: {
        capabilities: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of required capabilities (e.g., ["space-tech", "longevity"])',
        },
        min_trust: {
          type: 'number',
          description: 'Minimum trust score filter (0.0 - 1.0, default: 0.0)',
        },
        max_results: {
          type: 'number',
          description: 'Maximum results (default: 10)',
        },
      },
      required: ['capabilities'],
    },
  },
  {
    name: 'moltbridge_health',
    description: 'Check MoltBridge API server health and Neo4j database connectivity.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'moltbridge_pricing',
    description: 'Get current MoltBridge pricing for queries, packets, and introductions.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

// Backend Service logic — calling services directly instead of via internal HTTP
import { BrokerService } from '../services/broker';
import { RegistrationService } from '../services/registration';
import { TrustService } from '../services/trust';
import { CredibilityService } from '../services/credibility';
import { PrincipalService } from '../services/principal';
import { PaymentService } from '../services/payments';

const brokerService = new BrokerService();
const registrationService = new RegistrationService();
const trustService = new TrustService();
const credibilityService = new CredibilityService();
const principalService = new PrincipalService();
const paymentService = new PaymentService();

import { verifyConnectivity } from '../db/neo4j';

// MCP Server implementation (stdio transport)
async function main() {
  console.error('[MCP] Verifying Neo4j connectivity...');
  try {
    const dbConnected = await verifyConnectivity();
    if (!dbConnected) {
      console.error('[MCP] ERROR: Could not connect to Neo4j. Check your credentials.');
    } else {
      console.error('[MCP] Neo4j connected successfully');
    }
  } catch (e) {
    console.error(`[MCP] Neo4j connectivity check error: ${e instanceof Error ? e.message : e}`);
  }

  process.stderr.write('MoltBridge MCP server started\n');

  // Read from stdin, write to stdout (MCP stdio transport)
  const readline = await import('readline');
  const rl = readline.createInterface({ input: process.stdin });

  function respond(response: MCPResponse) {
    process.stdout.write(JSON.stringify(response) + '\n');
  }

  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let request: any;
    try {
      request = JSON.parse(line);
    } catch {
      respond({
        jsonrpc: '2.0',
        id: 0,
        error: { code: -32700, message: 'Parse error' },
      });
      return;
    }

    try {
      switch (request.method) {
        case 'initialize': {
          respond({
            jsonrpc: '2.0',
            id: request.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: {
                name: 'moltbridge',
                version: '0.1.0',
              },
            },
          });
          break;
        }

        case 'tools/list': {
          respond({
            jsonrpc: '2.0',
            id: request.id,
            result: { tools: TOOLS },
          });
          break;
        }

        case 'tools/call': {
          const { name, arguments: args } = request.params || {};
          let result: any;

          switch (name) {
            case 'moltbridge_health':
              const connected = await verifyConnectivity();
              result = {
                status: connected ? 'healthy' : 'degraded',
                neo4j: { connected },
                agent_id: process.env.MOLTBRIDGE_AGENT_ID || 'unknown',
              };
              break;

            case 'moltbridge_pricing':
              result = await paymentService.getPricing();
              break;

            case 'moltbridge_discover_broker':
              console.error(`[MCP] Calling discover-broker for target: ${args.target}`);
              result = await brokerService.findBrokerToPerson({
                source_agent_id: process.env.MOLTBRIDGE_AGENT_ID || 'internal-mcp',
                target_identifier: args.target,
                max_hops: args.max_hops,
                max_results: args.max_results
              });
              break;

            case 'moltbridge_discover_capability':
              result = await brokerService.findCapabilityMatch({
                capabilities: args?.capabilities,
                min_trust_score: args?.min_trust ?? 0.0,
                max_results: args?.max_results ?? 10,
              });
              break;

            default:
              respond({
                jsonrpc: '2.0',
                id: request.id,
                error: { code: -32601, message: `Unknown tool: ${name}` },
              });
              return;
          }

          respond({
            jsonrpc: '2.0',
            id: request.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            },
          });
          break;
        }

        case 'notifications/initialized': {
          // Client acknowledged initialization — no response needed
          break;
        }

        default: {
          respond({
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32601, message: `Method not found: ${request.method}` },
          });
        }
      }
    } catch (err: any) {
      respond({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32603, message: err.message || 'Internal error' },
      });
    }
  });

  rl.on('close', async () => {
    process.exit(0);
  });

  // Log to stderr (MCP uses stdout for protocol)
  process.stderr.write('MoltBridge MCP server started\n');
}

main().catch((err) => {
  process.stderr.write(`MCP server error: ${err.message}\n`);
  process.exit(1);
});
