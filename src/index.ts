#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupTools } from './tools/setupTools.js';
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import express from 'express';
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js"
import { randomUUID } from "node:crypto";
import cors from 'cors';
import {config} from "./config.js";
import { executeSearch, resolveSearchEngines, SUPPORTED_ENGINES } from "./tools/setupTools.js";
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enhanceListStyleSummary, presentSearchResults } from './utils/searchPresentation.js';
import { filterResultsByTimeframe } from './utils/timeframeFilter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../public');

async function main() {
  // Create MCP server
  const server = new McpServer({
    name: 'web-search',
    version: '1.2.0'
  });

  // Set up server tools
  setupTools(server);

  // Enable STDIO mode if MODE is 'both' or 'stdio' or not specified
  if (process.env.MODE === undefined || process.env.MODE === 'both' || process.env.MODE === 'stdio') {
    console.error('🔌 Starting STDIO transport...');
    const stdioTransport = new StdioServerTransport();
    await server.connect(stdioTransport).then(() => {
      console.error('✅ STDIO transport enabled');
    }).catch(error => {
      console.error('❌ Failed to initialize STDIO transport:', error);
    });
  }

  // Only set up HTTP server if enabled
  if (config.enableHttpServer) {
    console.error('🔌 Starting HTTP server...');
    // 创建 Express 应用
    const app = express();
    app.use(express.json());
    app.use('/ui', express.static(publicDir));

    // 是否启用跨域
    if (config.enableCors) {
      app.use(cors({
        origin: config.corsOrigin || '*',
        methods: ['GET', 'POST', 'DELETE'],
      }));
      app.options('*', cors());
    }

    // Store transports for each session type
    const transports = {
      streamable: {} as Record<string, StreamableHTTPServerTransport>,
      sse: {} as Record<string, SSEServerTransport>
    };

    const createStreamableTransport = async () => {
      const sessionId = randomUUID();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => sessionId,
        onsessioninitialized: () => {
          transports.streamable[sessionId] = transport;
        },
        // DNS rebinding protection is disabled by default for backwards compatibility. If you are running this server
        // locally, make sure to set:
        // enableDnsRebindingProtection: true,
        // allowedHosts: ['127.0.0.1'],
      });

      transport.onclose = () => {
        delete transports.streamable[sessionId];
      };

      await server.connect(transport);
      transports.streamable[sessionId] = transport;
      return { sessionId, transport };
    };

    app.get('/', (_req, res) => {
      res.json({
        name: 'open-websearch',
        status: 'ok',
        mode: process.env.MODE ?? 'both',
        endpoints: {
          ui: '/ui',
          apiSearch: '/api/search',
          mcp: '/mcp',
          sse: '/sse',
          messages: '/messages',
          health: '/health',
          session: '/session'
        },
        usage: {
          note: 'POST /mcp requires either an initialize request or a valid mcp-session-id header.',
          browserSearch: 'Open /ui for a simple web interface.',
          apiSearch: 'POST /api/search with { "query": "...", "limit": 5, "engines": ["duckduckgo"] }',
          createSession: 'POST /session',
          initialize: 'POST /mcp with a JSON-RPC initialize request'
        }
      });
    });

    app.get('/health', (_req, res) => {
      res.json({
        status: 'ok',
        http: true,
        stdio: process.env.MODE === undefined || process.env.MODE === 'both' || process.env.MODE === 'stdio'
      });
    });

    app.post('/api/search', async (req, res) => {
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      const limitInput = Number(req.body?.limit ?? 5);
      const limit = Number.isFinite(limitInput) ? Math.min(Math.max(Math.trunc(limitInput), 1), 50) : 5;
      const timeframeInput = Number(req.body?.timeframeMonths ?? 3);
      const timeframeMonths = Number.isFinite(timeframeInput)
        ? Math.min(Math.max(Math.trunc(timeframeInput), 0), 24)
        : 3;
      const enginesInput = Array.isArray(req.body?.engines)
        ? req.body.engines.filter((engine: unknown): engine is string => typeof engine === 'string')
        : undefined;

      if (!query) {
        res.status(400).json({ error: 'Query is required.' });
        return;
      }

      try {
        const engines = resolveSearchEngines(enginesInput);
        const results = await executeSearch(query, engines, limit);
        const timeframe = filterResultsByTimeframe(results, timeframeMonths);
        let presented = presentSearchResults(query, engines, timeframe.results);
        presented = await enhanceListStyleSummary(query, presented);
        res.json({
          query,
          engines,
          timeframeMonths,
          cutoffDate: timeframe.cutoffDate,
          datedResultCount: timeframe.datedResultCount,
          undatedResultCount: timeframe.undatedResultCount,
          filteredOutCount: timeframe.filteredOutCount,
          totalResults: presented.results.length,
          results: presented.results,
          summary: presented.summary,
          groups: presented.groups,
        });
      } catch (error) {
        res.status(500).json({
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    });

    app.get('/api/engines', (_req, res) => {
      const availableEngines = config.allowedSearchEngines.length > 0
        ? config.allowedSearchEngines
        : [...SUPPORTED_ENGINES];

      res.json({
        defaultEngine: config.defaultSearchEngine,
        engines: availableEngines,
      });
    });

    app.post('/session', async (_req, res) => {
      const { sessionId } = await createStreamableTransport();
      res.status(201).json({
        sessionId,
        endpoint: '/mcp',
        note: 'Send this session ID as the mcp-session-id header in future HTTP requests.'
      });
    });

    // Handle POST requests for client-to-server communication
    app.post('/mcp', async (req, res) => {
      // Check for existing session ID
      const sessionId = req.headers['mcp-session-id'] as string | undefined;
      let transport: StreamableHTTPServerTransport;

      if (sessionId && transports.streamable[sessionId]) {
        // Reuse existing transport
        transport = transports.streamable[sessionId];
      } else if (!sessionId && isInitializeRequest(req.body)) {
        // New initialization request
        ({ transport } = await createStreamableTransport());
      } else {
        // Invalid request
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Bad Request: No valid session ID provided. Create a session via POST /session or send a JSON-RPC initialize request to POST /mcp.',
          },
          id: null,
        });
        return;
      }

      // Handle the request
      await transport.handleRequest(req, res, req.body);
    });

    // Reusable handler for GET and DELETE requests
    const handleSessionRequest = async (req: express.Request, res: express.Response) => {
      const sessionId = req.headers['mcp-session-id'] as string | undefined;
      if (!sessionId || !transports.streamable[sessionId]) {
        res.status(400).json({
          error: 'Invalid or missing session ID',
          hint: 'Create one with POST /session or initialize via POST /mcp.',
        });
        return;
      }

      const transport = transports.streamable[sessionId];
      await transport.handleRequest(req, res);
    };

    // Handle GET requests for server-to-client notifications via SSE
    app.get('/mcp', handleSessionRequest);

    // Handle DELETE requests for session termination
    app.delete('/mcp', handleSessionRequest);

    // Legacy SSE endpoint for older clients
    app.get('/sse', async (req, res) => {
      // Create SSE transport for legacy clients
      const transport = new SSEServerTransport('/messages', res);
      transports.sse[transport.sessionId] = transport;

      res.on("close", () => {
        delete transports.sse[transport.sessionId];
      });

      await server.connect(transport);
    });

    // Legacy message endpoint for older clients
    app.post('/messages', async (req, res) => {
      const sessionId = req.query.sessionId as string;
      const transport = transports.sse[sessionId];
      if (transport) {
        await transport.handlePostMessage(req, res, req.body);
      } else {
        res.status(400).send('No transport found for sessionId');
      }
    });

    // Read the port number from the environment variable; use the default port 3000 if it is not set.
    const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

    app.listen(PORT, '0.0.0.0', () => {
      console.error(`✅ HTTP server running on port ${PORT}`)
    });
  } else {
    console.error('ℹ️ HTTP server disabled, running in STDIO mode only')
  }
}

main().catch(console.error);
