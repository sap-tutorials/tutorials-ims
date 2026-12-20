// srv/lib/mcp-compose-router.js
import cds from '@sap/cds';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
// Adapter internals — deep imports (see spec "Deep-import risk").
import { registerGenericReadTool } from '@cap-js/mcp/lib/tools/query.js';
import { registerCallActionTool, registerPerActionTools } from '@cap-js/mcp/lib/tools/call.js';
import { registerDescribeTool } from '@cap-js/mcp/lib/tools/describe.js';
import { getInstructions } from '@cap-js/mcp/lib/utils/tools-shared.js';
import { checkAuthorization } from '@cap-js/mcp/lib/auth.js';
import { resolvePrefix } from '@cap-js/mcp/lib/utils/service-name.js';
import { getDescription } from '@cap-js/mcp/lib/utils/cds-to-schema.js';
import { registerResources as realRegisterResources } from './mcp-resources.js';
import { loadPrompts, listPrompts, getPrompt } from './mcp-prompt-loader.js';
import * as metrics from './metrics.js';
import { isFlagEnabled } from './feature-flags/db-flags.js';

const LOG = cds.log('mcp-compose');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROMPT_DIR = path.join(__dirname, '..', 'mcp', 'prompts');

let _promptMap = null;
export function promptMapSingleton() {
  if (_promptMap) return _promptMap;
  try { _promptMap = loadPrompts(PROMPT_DIR); }
  catch (e) { LOG.error(`prompt load failed — ${e.message}`); _promptMap = new Map(); }
  return _promptMap;
}

export function flags() {
  // DB-driven (ImsConfig flag.mcp.*, #2060) — all default ON. On a cold cache
  // (e.g. boot-time route mount) each read returns the declared default; the
  // per-request paths read the warm DB value.
  return {
    phase3: isFlagEnabled('MCP_PHASE3_ENABLED'),
    resources: isFlagEnabled('MCP_RESOURCES_ENABLED'),
    prompts: isFlagEnabled('MCP_PROMPTS_ENABLED'),
    adminTools: isFlagEnabled('MCP_ADMIN_TOOLS_ENABLED'),
  };
}

/** Wire tools + (optionally) resources + prompts onto `server`, set capabilities. */
export async function buildServer(server, srv, { entities, actions }, deps = {}) {
  const f = flags();
  const prefix = resolvePrefix(srv.definition);
  const usePerActionTools = cds.env.mcp?.per_action_tool === true;
  // Tools — reuse adapter fns (injected in tests).
  const registerTools = deps.registerTools ?? (() => {
    const entityCount = Object.keys(entities).length;
    const actionCount = Object.keys(actions).length;
    if (entityCount > 0 || actionCount > 0) {
      if (entityCount > 0 || !usePerActionTools) {
        registerDescribeTool(server, srv, entities, actions, prefix);
      }
      registerGenericReadTool(server, srv, entities, prefix);
      (usePerActionTools ? registerPerActionTools : registerCallActionTool)(server, srv, actions, prefix);
    } else {
      // Mirror adapter parity: empty service must still respond to tools/list with {tools:[]}.
      server.server.setRequestHandler('tools/list', () => ({ tools: [] }));
    }
  });

  // Build full caps FIRST, register ONCE, THEN wire request handlers.
  // SDK's setRequestHandler calls assertRequestHandlerCapability which throws
  // "Server does not support <capability>" if registerCapabilities hasn't been called yet.
  const caps = { tools: { listChanged: false } };
  if (f.resources) caps.resources = { subscribe: false, listChanged: false };
  if (f.prompts)   caps.prompts   = { listChanged: false };
  server.server.registerCapabilities(caps);

  registerTools();

  if (f.resources) {
    (deps.registerResourcesFn ?? realRegisterResources)(server, {});
  }
  if (f.prompts) {
    const map = deps.promptMap ?? promptMapSingleton();
    server.server.setRequestHandler('prompts/list', () => ({ prompts: listPrompts(map) }));
    server.server.setRequestHandler('prompts/get', (req) => getPrompt(map, req.params.name, req.params.arguments ?? {}));
  }

  return server;
}

/** Express router that composes tools + resources + prompts per request.
 *
 * Fallback semantics: if buildServer/transport throws we return a JSON-RPC 500
 * for THIS request and bump `mcp_compose_fallback_total`; the NEXT request still
 * tries compose. A hard, permanent fallback (unmount compose, let `@cap-js/mcp`
 * autowire the plain adapter) is the `MCP_PHASE3_ENABLED=false` operator lever
 * (Task 8), NOT an automatic per-request router swap — swapping routers mid-flight
 * is not safe with the stateless StreamableHTTP transport.
 */
export default function makeComposeRouter(srv) {
  const router = express.Router();
  // Mirror @cap-js/mcp/lib/index.js: stateless transport returns 405 on GET.
  router.get('/', (_req, res) => {
    res
      .set('Allow', 'POST')
      .status(405)
      .json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed.' },
        id: null,
      });
  });

  router.post('/', async (req, res) => {
    try {
      let requestService = srv;
      if (cds?.context?.model?.definitions) requestService = cds.context.model.definitions[srv.name] ?? srv;
      const { entities, actions, error } = checkAuthorization(requestService);
      if (error) {
        return res.status(error.code).json({
          jsonrpc: '2.0',
          error: { code: error.code === 401 ? -32001 : -32003, message: `Authorization error (${error.code}): Not authorized to access ${srv.name}.` },
          id: req.body?.id || null,
        });
      }
      const prefix = resolvePrefix(srv.definition);
      const factory = async () => {
        const server = new McpServer(
          { name: srv.name, version: '1.0.0', description: getDescription(srv.definition) || `MCP server for ${srv.name}` },
          { instructions: getInstructions(srv.definition, null, prefix) },
        );
        await buildServer(server, srv, { entities, actions });
        return server;
      };
      const handler = createMcpHandler(factory);
      await toNodeHandler(handler)(req, res, req.body);
    } catch (err) {
      const correlationId = `mcpc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      LOG.error(`compose request failed [${correlationId}] — ${err.message}`);
      metrics.counter?.('mcp_compose_fallback_total');
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: `Internal error (id: ${correlationId})` }, id: req.body?.id || null });
      }
    }
  });
  return router;
}
