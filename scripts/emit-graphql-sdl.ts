import cds from '@sap/cds';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const _require = createRequire(import.meta.url);

/**
 * Emit the GraphQL SDL string for the project's @graphql-annotated services.
 *
 * All three GraphQL services (KnowledgeGraphService, SearchService,
 * DeveloperService) use service-level @graphql annotation. The plugin's
 * `served` hook detects service-level @graphql only — entity-level
 * @protocol does not register the service for GraphQL.
 *
 * Avoids the ESM/CJS dual-instance "Cannot use GraphQLObjectType from another module"
 * problem by using require() for all graphql-plugin and graphql-js modules (CJS path).
 *
 * Task 8 stub — CLI harness added in Task 9.
 *
 * @param csn  Pre-loaded CSN. If omitted, cds.load('srv/') is called.
 * @returns    SDL string (LF-normalised).
 */
export async function emitSdl(csn?: unknown): Promise<string> {
  const model: any = csn ?? (await cds.load('srv/'));

  // Register the graphql protocol so serviceinfo recognises service-level @graphql
  // annotations (cds-plugin.js sets cds.env.protocols.graphql).  This is idempotent.
  _require('@cap-js/graphql/cds-plugin.js');

  const { generateSchema4 } = _require('@cap-js/graphql/lib/schema') as {
    generateSchema4: (services: Record<string, unknown>) => unknown;
  };

  const linked: any = cds.linked(model);
  const serviceinfo: any[] = (cds as any).compile.to.serviceinfo(model);

  // All GraphQL services use service-level @graphql annotation.
  // Detect via cds.compile.to.serviceinfo(...).endpoints kind === 'graphql'.
  const services: Record<string, unknown> = Object.fromEntries(
    (linked.services as any[])
      .map((s: any) => [s.name, new (cds.ApplicationService as any)(s.name, linked)])
      .filter(([, service]: [string, any]) => {
        return serviceinfo
          .find((si: any) => si.name === service.name)
          ?.endpoints?.some((e: any) => e.kind === 'graphql');
      })
  );

  const { publicGraphQLServices } = _require('../srv/lib/graphql-public-services.cjs');
  const schema = generateSchema4(publicGraphQLServices(services));

  // generateSchema4 returns a GraphQLSchema object; printSchema turns it into SDL.
  // Use require() to stay in the CJS realm and avoid the dual-instance error.
  const { printSchema } = _require('graphql') as { printSchema: (s: unknown) => string };
  const sdl: string = printSchema(schema);

  // Normalise CRLF → LF so JS regex `$` anchors work correctly on Windows.
  return sdl.replace(/\r\n/g, '\n');
}

// CLI harness — only runs when invoked directly (not when imported as a module).
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const path = await import('node:path');
  const sdl = await emitSdl();
  const body = sdl.trimEnd() + '\n';
  mkdirSync('graphql', { recursive: true });
  writeFileSync(path.join('graphql', 'schema.graphql'), body, 'utf8');
  // Also emit a served copy under srv/ so `cds build --production` ships it into
  // gen/srv/srv/graphql/schema.graphql, where the /graphql/schema.graphql bootstrap
  // route (srv/server.js) reads it via an import.meta.url-relative path. Same emit
  // run → the two copies never drift. srv/graphql/ is gitignored (#2227).
  mkdirSync(path.join('srv', 'graphql'), { recursive: true });
  writeFileSync(path.join('srv', 'graphql', 'schema.graphql'), body, 'utf8');
  console.log(`wrote graphql/schema.graphql + srv/graphql/schema.graphql (${sdl.length} bytes)`);
}
