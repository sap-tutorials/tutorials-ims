import type { PersonaId, PersonaInfo, RuntimeMode, StarterTemplate } from '../types/platform';

export const PERSONAS: Record<PersonaId, PersonaInfo> = {
  admin: {
    id: 'admin',
    label: 'Admin',
    user: 'alice.admin@sap-developers.example',
    roles: ['admin', 'authenticated-user', 'viewer'],
    scopes: ['$XSAPPNAME.Admin', '$XSAPPNAME.Viewer'],
    description: 'Full administrative scope across OData actions, services, and subaccount operations.',
  },
  developer: {
    id: 'developer',
    label: 'Developer',
    user: 'dev.builder@sap-developers.example',
    roles: ['developer', 'authenticated-user', 'viewer'],
    scopes: ['$XSAPPNAME.Developer', '$XSAPPNAME.Viewer'],
    description: 'Application developer with deploy, bind, and authenticated CAP service access.',
  },
  viewer: {
    id: 'viewer',
    label: 'Viewer',
    user: 'carol.viewer@sap-developers.example',
    roles: ['viewer', 'authenticated-user'],
    scopes: ['$XSAPPNAME.Viewer'],
    description: 'Read-only catalog scope (write actions restricted by @requires).',
  },
  anonymous: {
    id: 'anonymous',
    label: 'Anonymous',
    user: 'anonymous',
    roles: [],
    scopes: [],
    description: 'Unauthenticated caller — tests OAuth 2.0 service on SAP platform 401/403 guards.',
  },
};

export const RUNTIME_META: Record<
  RuntimeMode,
  { id: RuntimeMode; shortLabel: string; title: string; subtitle: string }
> = {
  cap: {
    id: 'cap',
    shortLabel: 'CAP',
    title: 'CAP Node.js',
    subtitle: 'CDS Compiler + OData V4 + Custom Handlers',
  },
  python: {
    id: 'python',
    shortLabel: 'Python',
    title: 'Python AI & HANA',
    subtitle: 'SAP AI Core SDK + SAP HANA Cloud Vector Engine',
  },
  platform: {
    id: 'platform',
    shortLabel: 'Platform Sim',
    title: 'SAP Business AI Platform Simulator',
    subtitle: 'Cloud Foundry / Kyma + MTA + AppRouter + OAuth 2.0',
  },
  mesh: {
    id: 'mesh',
    shortLabel: 'Platform Mesh',
    title: 'Full Virtual Platform Mesh',
    subtitle: 'AppRouter → OAuth 2.0 → Destination → CAP → Python AI',
  },
};

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: 'cap-bookshop',
    runtime: 'cap',
    title: 'CAP Bookshop OData V4',
    subtitle: 'CDS Domain Model, CSV Seed Data & Node.js Handlers',
    description:
      'Complete SAP Cloud Application Programming Model service with @requires authorization, custom submitOrder action, and before/on/after event handlers.',
    defaultFile: 'srv/cat-service.js',
    defaultRequest: {
      method: 'GET',
      path: '/odata/v4/catalog/Books',
      body: '{\n  "book": 201,\n  "quantity": 2\n}',
    },
    quickEndpoints: [
      { label: 'GET Books', method: 'GET', path: '/odata/v4/catalog/Books' },
      { label: 'GET $metadata', method: 'GET', path: '/odata/v4/catalog/$metadata' },
      {
        label: 'POST submitOrder',
        method: 'POST',
        path: '/odata/v4/catalog/submitOrder',
        body: '{\n  "book": 201,\n  "quantity": 2\n}',
      },
      {
        label: 'POST Oversell (409)',
        method: 'POST',
        path: '/odata/v4/catalog/submitOrder',
        body: '{\n  "book": 201,\n  "quantity": 999\n}',
      },
    ],
    files: [
      {
        name: 'db/schema.cds',
        content: `namespace my.bookshop;

entity Books {
  key ID     : Integer;
      title  : String(111);
      author : String(111);
      stock  : Integer;
      price  : Decimal(9, 2);
}

entity Orders {
  key ID       : Integer;
      book_ID  : Integer;
      quantity : Integer;
      buyer    : String(111);
}
`,
      },
      {
        name: 'db/data/Books.csv',
        content: `ID;title;author;stock;price
201;Wuthering Heights;Emily Bronte;12;11.11
207;Jane Eyre;Charlotte Bronte;11;12.34
251;The Raven;Edgar Allan Poe;333;13.13
252;Eleonora;Edgar Allan Poe;555;14.00
271;Catweazle;Richard Carpenter;22;15.50
`,
      },
      {
        name: 'srv/cat-service.cds',
        content: `using { my.bookshop as my } from '../db/schema';

service CatalogService @(path: '/odata/v4/catalog') {
  @readonly
  entity Books as projection on my.Books;

  @requires: 'authenticated-user'
  entity Orders as projection on my.Orders;

  @requires: ['admin', 'developer']
  action submitOrder(book: Integer, quantity: Integer) returns {
    book           : Integer;
    quantity       : Integer;
    remainingStock : Integer;
    status         : String;
  };
}
`,
      },
      {
        name: 'srv/cat-service.js',
        content: `const cds = require('@sap/cds');

module.exports = cds.service.impl(async function () {
  const { Books } = this.entities;

  // Validate order quantity before executing submitOrder
  this.before('submitOrder', (req) => {
    const { quantity } = req.data;
    if (!quantity || quantity < 1) {
      return req.reject(400, 'Order quantity must be at least 1.');
    }
  });

  // Custom action handler using CAP CQL (SELECT / UPDATE)
  this.on('submitOrder', async (req) => {
    const { book, quantity } = req.data;
    const item = await SELECT.one.from(Books).where({ ID: book });
    if (!item) {
      return req.reject(404, \`Book #\${book} was not found.\`);
    }
    if (item.stock < quantity) {
      return req.reject(409, \`\${quantity} exceeds available stock (\${item.stock}) for "\${item.title}".\`);
    }
    const remainingStock = item.stock - quantity;
    await UPDATE(Books).set({ stock: remainingStock }).where({ ID: book });
    console.log(\`Order confirmed for "\${item.title}": -\${quantity} (remaining: \${remainingStock})\`);
    return { book, quantity, remainingStock, status: 'CONFIRMED' };
  });

  // Dynamic discount annotation after reading Books
  this.after('READ', 'Books', (each) => {
    if (each.stock > 100) {
      each.title = \`\${each.title} -- 11% discount!\`;
    }
  });
});
`,
      },
    ],
  },
  {
    id: 'python-hana-rag',
    runtime: 'python',
    title: 'Python SAP HANA Cloud Vector RAG',
    subtitle: 'SAP AI Core Generative AI Hub + HANA Cloud Vector Engine',
    description:
      'End-to-end Retrieval-Augmented Generation pipeline using gen_ai_hub, hdbcli COSINE_SIMILARITY on SAP_DOCS_VECTORS, hana_ml DataFrame, and cfenv service bindings.',
    defaultFile: 'main.py',
    files: [
      {
        name: 'main.py',
        content: `"""SAP Business AI Platform — SAP HANA Cloud Vector Engine RAG Demo."""
from cfenv import AppEnv
from hdbcli import dbapi
from hana_ml import dataframe as hdf
from gen_ai_hub.proxy.native.openai import embeddings, chat

# 1. Inspect bound services from Cloud Foundry runtime on SAP platform (VCAP_SERVICES)
env = AppEnv()
hana_service = env.get_service(label="hana")
ai_service = env.get_service(label="aicore")
print("Bound HANA service:", hana_service.name if hana_service else "hana-vector-db")
print("Bound AI Core service:", ai_service.name if ai_service else "sap-ai-core")

# 2. Embed the developer question using SAP AI Core Generative AI Hub
question = "How do I build clean-core AI extensions on SAP Business AI Platform?"
emb_response = embeddings.create(
    model_name="text-embedding-3-small",
    input=question,
)
query_vector = emb_response.data[0].embedding
vector_literal = "[" + ",".join(f"{v:.4f}" for v in query_vector[:8]) + "]"
print(f"Generated query embedding (dims={len(query_vector)})")

# 3. Run semantic similarity search in SAP HANA Cloud Vector Engine
conn = dbapi.connect(
    address=hana_service.credentials.get("host", "hana-eu10.hanacloud.ondemand.com") if hana_service else "localhost",
    port=int(hana_service.credentials.get("port", 443)) if hana_service else 443,
    user=hana_service.credentials.get("user", "DBADMIN") if hana_service else "DBADMIN",
    password=hana_service.credentials.get("password", "") if hana_service else "",
)
cursor = conn.cursor()
sql = """
SELECT TOP 3
  DOC_ID,
  TITLE,
  CONTENT,
  COSINE_SIMILARITY(EMBEDDING, TO_REAL_VECTOR(?)) AS SIMILARITY
FROM SAP_DOCS_VECTORS
ORDER BY SIMILARITY DESC
"""
cursor.execute(sql, (vector_literal,))
matches = cursor.fetchall()
print(f"Retrieved {len(matches)} top vector matches from SAP_DOCS_VECTORS:")
for doc_id, title, _content, score in matches:
    print(f"  - [{doc_id}] {title} (cosine={score:.3f})")

# 4. Inspect analytical summary via hana_ml ConnectionContext
cc = hdf.ConnectionContext(connection=conn)
df_docs = cc.table("SAP_DOCS_VECTORS")
print("hana_ml DataFrame row count:", df_docs.count())

# 5. Ground the final LLM response with retrieved SAP HANA Cloud context
context_block = "\\n".join(f"- {title}: {content}" for _, title, content, _ in matches)
completion = chat.completions.create(
    model_name="gpt-4o-mini",
    messages=[
        {"role": "system", "content": "You are an SAP Business AI Platform architect. Answer concisely using the provided context."},
        {"role": "user", "content": f"Context:\\n{context_block}\\n\\nQuestion: {question}"},
    ],
)
print("\\n=== Grounded RAG Answer ===")
print(completion.choices[0].message.content)
`,
      },
    ],
  },
  {
    id: 'platform-mta-sim',
    runtime: 'platform',
    title: 'SAP Business AI Platform Simulator',
    subtitle: 'MTA Deployment, AppRouter Routing & OAuth 2.0 Security',
    description:
      'Simulate Global Account, Subaccount, Cloud Foundry runtime on SAP platform, Kyma runtime on SAP platform, mta.yaml dependency graphs, VCAP_SERVICES bindings, and xs-app.json route tracing.',
    defaultFile: 'mta.yaml',
    defaultCommand: 'btp list accounts/subaccount',
    files: [
      {
        name: 'mta.yaml',
        content: `_schema-version: "3.2"
ID: bookshop-ai
version: 1.0.0
description: Clean-core Bookshop AI application on SAP Business AI Platform

modules:
  - name: bookshop-db-deployer
    type: hdb
    path: gen/db
    requires:
      - name: bookshop-hana

  - name: bookshop-srv
    type: nodejs
    path: gen/srv
    provides:
      - name: srv-api
        properties:
          srv-url: \${default-url}
    requires:
      - name: bookshop-hana
      - name: bookshop-auth
      - name: bookshop-dest

  - name: bookshop-approuter
    type: approuter.nodejs
    path: approuter
    requires:
      - name: bookshop-auth
      - name: bookshop-dest
      - name: srv-api
        group: destinations
        properties:
          name: srv-api
          url: ~{srv-url}
          forwardAuthToken: true

resources:
  - name: bookshop-hana
    type: com.sap.xs.hdi-container
    parameters:
      service: hana
      service-plan: hdi-shared

  - name: bookshop-auth
    type: org.cloudfoundry.managed-service
    parameters:
      service: xsuaa
      service-plan: application
      path: ./xs-security.json

  - name: bookshop-dest
    type: org.cloudfoundry.managed-service
    parameters:
      service: destination
      service-plan: lite
`,
      },
      {
        name: 'xs-app.json',
        content: `{
  "welcomeFile": "/index.html",
  "authenticationMethod": "route",
  "routes": [
    {
      "source": "^/odata/v4/catalog/(.*)$",
      "target": "/odata/v4/catalog/$1",
      "destination": "srv-api",
      "authenticationType": "xsuaa",
      "scope": "$XSAPPNAME.Viewer"
    },
    {
      "source": "^/admin/(.*)$",
      "target": "/admin/$1",
      "destination": "srv-api",
      "authenticationType": "xsuaa",
      "scope": "$XSAPPNAME.Admin"
    },
    {
      "source": "^/health$",
      "target": "/health",
      "destination": "srv-api",
      "authenticationType": "none"
    }
  ]
}
`,
      },
      {
        name: 'xs-security.json',
        content: `{
  "xsappname": "bookshop-ai",
  "tenant-mode": "dedicated",
  "description": "OAuth 2.0 service on SAP platform security descriptor",
  "scopes": [
    {
      "name": "$XSAPPNAME.Viewer",
      "description": "Read catalog books and view AI recommendations"
    },
    {
      "name": "$XSAPPNAME.Developer",
      "description": "Submit orders and invoke enrichment pipelines"
    },
    {
      "name": "$XSAPPNAME.Admin",
      "description": "Full administrative access"
    }
  ],
  "role-templates": [
    {
      "name": "BookshopViewer",
      "description": "Read-only Bookshop access",
      "scope-references": ["$XSAPPNAME.Viewer"]
    },
    {
      "name": "BookshopAdmin",
      "description": "Full Bookshop administration",
      "scope-references": ["$XSAPPNAME.Viewer", "$XSAPPNAME.Developer", "$XSAPPNAME.Admin"]
    }
  ]
}
`,
      },
      {
        name: 'commands.sh',
        content: `# Interactive walkthrough on SAP Business AI Platform
# Run any btp / cf / mbt command in the Platform Cockpit CLI tab!

btp target --global-account sap-ai-global --subaccount dev-ai-subaccount
btp list accounts/entitlement
cf target -o dev-ai-org -s dev
cf services
mbt build
cf deploy mta_archives/bookshop-ai_1.0.0.mtar
cf apps
cf env bookshop-srv
`,
      },
    ],
  },
  {
    id: 'mesh-side-by-side',
    runtime: 'mesh',
    title: 'Full Virtual Platform Mesh',
    subtitle: 'AppRouter → OAuth 2.0 → Destination → CAP OData V4 → Python AI',
    description:
      'Trace a single end-to-end request across Application Router, OAuth 2.0 service on SAP platform (XSUAA), Destination Service, CAP Node.js OData V4, and Python SAP AI Core enrichment.',
    defaultFile: 'srv/cat-service.js',
    defaultRequest: {
      method: 'GET',
      path: '/odata/v4/catalog/Books',
      body: '{\n  "book": 201,\n  "quantity": 1\n}',
    },
    quickEndpoints: [
      { label: 'GET Enriched Books', method: 'GET', path: '/odata/v4/catalog/Books' },
      {
        label: 'POST submitOrder',
        method: 'POST',
        path: '/odata/v4/catalog/submitOrder',
        body: '{\n  "book": 201,\n  "quantity": 1\n}',
      },
      { label: 'GET Health (Public)', method: 'GET', path: '/health' },
    ],
    files: [
      {
        name: 'xs-app.json',
        content: `{
  "welcomeFile": "/index.html",
  "authenticationMethod": "route",
  "routes": [
    {
      "source": "^/odata/v4/catalog/(.*)$",
      "target": "/odata/v4/catalog/$1",
      "destination": "srv-api",
      "authenticationType": "xsuaa",
      "scope": "$XSAPPNAME.Viewer"
    },
    {
      "source": "^/health$",
      "target": "/health",
      "destination": "srv-api",
      "authenticationType": "none"
    }
  ]
}
`,
      },
      {
        name: 'xs-security.json',
        content: `{
  "xsappname": "bookshop-mesh",
  "tenant-mode": "dedicated",
  "scopes": [
    { "name": "$XSAPPNAME.Viewer", "description": "Read enriched catalog" },
    { "name": "$XSAPPNAME.Developer", "description": "Place orders and trigger AI enrichment" },
    { "name": "$XSAPPNAME.Admin", "description": "Manage mesh services" }
  ],
  "role-templates": [
    {
      "name": "MeshAdmin",
      "scope-references": ["$XSAPPNAME.Viewer", "$XSAPPNAME.Developer", "$XSAPPNAME.Admin"]
    }
  ]
}
`,
      },
      {
        name: 'mta.yaml',
        content: `_schema-version: "3.2"
ID: bookshop-mesh
version: 1.0.0

modules:
  - name: bookshop-srv
    type: nodejs
    path: gen/srv
    provides:
      - name: srv-api
        properties:
          srv-url: \${default-url}
    requires:
      - name: bookshop-hana
      - name: bookshop-auth
      - name: bookshop-dest
      - name: ai-enrich-api

  - name: ai-enrich-py
    type: python
    path: ai
    provides:
      - name: ai-enrich-api
        properties:
          ai-url: \${default-url}
    requires:
      - name: bookshop-hana
      - name: sap-ai-core

  - name: bookshop-approuter
    type: approuter.nodejs
    path: approuter
    requires:
      - name: bookshop-auth
      - name: bookshop-dest
      - name: srv-api
        group: destinations
        properties:
          name: srv-api
          url: ~{srv-url}
          forwardAuthToken: true

resources:
  - name: bookshop-hana
    type: com.sap.xs.hdi-container
  - name: bookshop-auth
    type: org.cloudfoundry.managed-service
    parameters:
      service: xsuaa
      service-plan: application
      path: ./xs-security.json
  - name: bookshop-dest
    type: org.cloudfoundry.managed-service
    parameters:
      service: destination
      service-plan: lite
  - name: sap-ai-core
    type: org.cloudfoundry.managed-service
    parameters:
      service: aicore
      service-plan: extended
`,
      },
      {
        name: 'db/schema.cds',
        content: `namespace my.mesh;

entity Books {
  key ID        : Integer;
      title     : String(111);
      author    : String(111);
      stock     : Integer;
      price     : Decimal(9, 2);
      aiSummary : String(500);
}
`,
      },
      {
        name: 'srv/cat-service.cds',
        content: `using { my.mesh as my } from '../db/schema';

service CatalogService @(path: '/odata/v4/catalog') {
  @requires: 'authenticated-user'
  entity Books as projection on my.Books;

  @requires: ['admin', 'developer']
  action submitOrder(book: Integer, quantity: Integer) returns {
    book           : Integer;
    quantity       : Integer;
    remainingStock : Integer;
    status         : String;
  };
}
`,
      },
      {
        name: 'srv/cat-service.js',
        content: `const cds = require('@sap/cds');

module.exports = cds.service.impl(async function () {
  const { Books } = this.entities;

  this.after('READ', 'Books', (each) => {
    if (!each.aiSummary) {
      each.aiSummary = \`Recommended side-by-side title: \${each.title}\`;
    }
  });

  this.on('submitOrder', async (req) => {
    const { book, quantity } = req.data;
    if (!quantity || quantity < 1) return req.reject(400, 'Quantity must be positive.');
    const item = await SELECT.one.from(Books).where({ ID: book });
    if (!item) return req.reject(404, \`Book #\${book} not found.\`);
    if (item.stock < quantity) return req.reject(409, 'Insufficient stock.');
    const remainingStock = item.stock - quantity;
    await UPDATE(Books).set({ stock: remainingStock }).where({ ID: book });
    return { book, quantity, remainingStock, status: 'CONFIRMED' };
  });
});
`,
      },
      {
        name: 'ai_enrich.py',
        content: `"""Side-by-side Python AI enrichment service invoked by the Virtual Platform Mesh."""
from gen_ai_hub.proxy.native.openai import chat

def enrich_book_catalog(books):
    enriched = []
    for book in books:
        res = chat.completions.create(
            model_name="gpt-4o-mini",
            messages=[
                {"role": "system", "content": "Summarize book value in one crisp sentence."},
                {"role": "user", "content": f"Title: {book.get('title')} by {book.get('author')}"},
            ],
        )
        enriched.append({**book, "aiSummary": res.choices[0].message.content})
    return enriched

if __name__ == "__main__":
    sample = [{"ID": 201, "title": "Wuthering Heights", "author": "Emily Bronte"}]
    print("Enriched mesh payload:", enrich_book_catalog(sample))
`,
      },
    ],
  },
];

export function getStarterForRuntime(runtime: RuntimeMode): StarterTemplate {
  return STARTER_TEMPLATES.find((t) => t.runtime === runtime) ?? STARTER_TEMPLATES[0];
}

export function getStarterById(id: string): StarterTemplate | undefined {
  return STARTER_TEMPLATES.find((t) => t.id === id);
}
