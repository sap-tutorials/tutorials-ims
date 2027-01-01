import { serializeIpynb } from '../lib/ipynb';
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
    subtitle: 'CDS Compiler + OData V4 + Fiori Elements + cds.test()',
  },
  python: {
    id: 'python',
    shortLabel: 'Python',
    title: 'Python AI & HANA',
    subtitle: 'Jupyter Notebooks + SAP AI Core SDK + SAP HANA Cloud Vector & KG',
  },
  platform: {
    id: 'platform',
    shortLabel: 'Platform Sim',
    title: 'SAP Business AI Platform Simulator',
    subtitle: 'Interactive CLI (btp, cf, kubectl, aem, jq) + MTA + AppRouter',
  },
  mesh: {
    id: 'mesh',
    shortLabel: 'Platform Mesh',
    title: 'Full Virtual Platform Mesh',
    subtitle: 'AppRouter → OAuth 2.0 → CAP → Event Mesh → MCP Gateway → Python AI',
  },
};

const HANA_KG_RAG_IPYNB = serializeIpynb([
  {
    id: 'kg-intro',
    kind: 'markdown',
    source: [
      '# SAP HANA Cloud Knowledge Graph & Vector RAG',
      '',
      'Combine **SPARQL 1.1 RDF triples** (`INSERT DATA` + `SPARQL_TABLE`) with **SAP HANA Cloud Vector Engine** (`COSINE_SIMILARITY`) and inline SVG visualization (`plot_bar`) on **SAP Business AI Platform**.',
    ].join('\n'),
  },
  {
    id: 'kg-insert',
    kind: 'code',
    source: [
      'from hdbcli import dbapi',
      '',
      'conn = dbapi.connect(address="hana-eu10.hanacloud.ondemand.com", port=443, user="DBADMIN", password="")',
      'cursor = conn.cursor()',
      '',
      '# 1. Insert domain triples into the SAP HANA Cloud Knowledge Graph Engine',
      'cursor.execute("""',
      "CALL SYS.SPARQL_EXECUTE('",
      '  PREFIX sap: <http://sap.example/>',
      '  INSERT DATA {',
      '    <http://sap.example/service/cap-ai> sap:uses <http://sap.example/service/hana-vector> .',
      '    <http://sap.example/service/cap-ai> sap:securedBy <http://sap.example/service/xsuaa> .',
      '    <http://sap.example/service/hana-vector> sap:powers <http://sap.example/pattern/rag> .',
      '    <http://sap.example/service/event-mesh> sap:triggers <http://sap.example/pattern/rag> .',
      '  }',
      "', '', ?, ?)",
      '""")',
      'print("Inserted 4 RDF triples into SAP HANA Cloud Knowledge Graph.")',
    ].join('\n'),
  },
  {
    id: 'kg-query',
    kind: 'code',
    source: [
      'import pandas as pd',
      '',
      '# 2. Query the Knowledge Graph with SPARQL_TABLE and render as a rich DataFrame',
      'cursor.execute("""',
      "SELECT * FROM SPARQL_TABLE('",
      '  PREFIX sap: <http://sap.example/>',
      '  SELECT ?subject ?predicate ?object WHERE {',
      '    ?subject ?predicate ?object .',
      '  } LIMIT 8',
      "')",
      '""")',
      'triples = cursor.fetchall()',
      'print(f"Knowledge Graph triples retrieved: {len(triples)}")',
      'pd.DataFrame([{"Subject": s, "Predicate": p, "Object": o} for s, p, o in triples])',
    ].join('\n'),
  },
  {
    id: 'kg-vector-chart',
    kind: 'code',
    source: [
      'from gen_ai_hub.proxy.native.openai import embeddings, chat',
      '',
      '# 3. Run semantic vector search + visualize cosine similarity as an inline SVG bar chart',
      'question = "How does SAP HANA Cloud Knowledge Graph enhance clean-core RAG?"',
      'vec = embeddings.create(model_name="text-embedding-3-small", input=question).data[0].embedding',
      'vec_lit = "[" + ",".join(f"{v:.4f}" for v in vec[:8]) + "]"',
      '',
      'cursor.execute("""',
      '  SELECT ID, TITLE, COSINE_SIMILARITY(EMBEDDING, TO_REAL_VECTOR(?)) AS SCORE',
      '  FROM SAP_DOCS_VECTORS',
      '  ORDER BY SCORE DESC',
      '  LIMIT 5',
      '""", (vec_lit,))',
      'rows = cursor.fetchall()',
      '',
      'labels = [f"Doc #{r[0]}" for r in rows]',
      'scores = [round(float(r[2]), 3) for r in rows]',
      'plot_bar("Top SAP HANA Cloud Vector Similarity Scores", labels, scores)',
      '',
      'answer = chat.completions.create(',
      '    model_name="gpt-4o-mini",',
      '    messages=[{"role": "user", "content": f"Summarize KG + Vector RAG for: {question}"}],',
      ')',
      'print("Grounded Answer:", answer.choices[0].message.content)',
    ].join('\n'),
  },
]);

const AI_AGENTS_IPYNB = serializeIpynb([
  {
    id: 'agents-intro',
    kind: 'markdown',
    source: [
      '# Code-Based AI Agents (CrewAI, LangGraph & SAP RPT-1)',
      '',
      'Build multi-agent workflows on **SAP Business AI Platform** using `@tool`, **CrewAI** (`Crew.kickoff()`), **LangGraph** (`StateGraph`), **SAP RPT-1** tabular foundation model (`RPT1Client`), and **A2A** (`AgentCard`).',
    ].join('\n'),
  },
  {
    id: 'agents-crewai',
    kind: 'code',
    source: [
      'from crewai import Agent, Task, Crew',
      'from crewai.tools import tool',
      '',
      '@tool("lookup_supplier_risk")',
      'def lookup_supplier_risk(supplier_id: str) -> str:',
      '    """Fetch clean-core supplier risk score from SAP S/4HANA."""',
      '    scores = {"SUP-100": "LOW (0.14)", "SUP-204": "HIGH (0.87)"}',
      '    return scores.get(supplier_id, "MEDIUM (0.42)")',
      '',
      'analyst = Agent(',
      '    role="Procurement Risk Analyst",',
      '    goal="Assess supplier delivery risks using SAP Business AI Platform tools",',
      '    backstory="Enterprise supply-chain specialist.",',
      '    tools=[lookup_supplier_risk],',
      ')',
      'task = Task(',
      '    description="Evaluate supplier SUP-204 and recommend mitigation steps.",',
      '    expected_output="Concise risk brief with action items.",',
      '    agent=analyst,',
      ')',
      'crew = Crew(agents=[analyst], tasks=[task])',
      'crew_output = crew.kickoff()',
      'print("CrewAI Result:", crew_output)',
    ].join('\n'),
  },
  {
    id: 'agents-langgraph',
    kind: 'code',
    source: [
      'from langgraph.graph import StateGraph, END',
      '',
      'def classify_node(state: dict) -> dict:',
      '    text = state.get("ticket", "")',
      '    priority = "P1" if "outage" in text.lower() else "P3"',
      '    return {**state, "priority": priority}',
      '',
      'def route_node(state: dict) -> dict:',
      '    team = "SRE-Response" if state.get("priority") == "P1" else "App-Support"',
      '    return {**state, "assigned_team": team, "status": "ROUTED"}',
      '',
      'graph = StateGraph(dict)',
      'graph.add_node("classify", classify_node)',
      'graph.add_node("route", route_node)',
      'graph.set_entry_point("classify")',
      'graph.add_edge("classify", "route")',
      'graph.add_edge("route", END)',
      '',
      'app = graph.compile()',
      'result = app.invoke({"ticket": "Production OData outage in eu10 region"})',
      'print("LangGraph State:", result)',
    ].join('\n'),
  },
  {
    id: 'agents-rpt1-a2a',
    kind: 'code',
    source: [
      'from sap_rpt_1 import RPT1Client',
      'from a2a import AgentCard',
      '',
      '# 1. Zero-shot tabular prediction with SAP RPT-1',
      'rpt = RPT1Client()',
      'prediction = rpt.predict(',
      '    table="/DMO/FLIGHT",',
      '    target_column="PRICE",',
      '    rows=[',
      '        {"CARRIER_ID": "LH", "SEATS_MAX": 330, "SEATS_OCCUPIED": 310},',
      '        {"CARRIER_ID": "UA", "SEATS_MAX": 290, "SEATS_OCCUPIED": 220},',
      '    ],',
      ')',
      'prediction',
      'print("SAP RPT-1 Prediction:", prediction)',
      '',
      '# 2. Publish interoperable A2A AgentCard descriptor',
      'card = AgentCard(',
      '    name="sap-procurement-guard",',
      '    description="Multi-agent procurement risk & escalation advisor on SAP Business AI Platform",',
      '    url="https://agents.sap-platform.example/a2a/procurement-guard",',
      '    skills=["supplier-risk", "rpt1-forecast", "incident-routing"],',
      ')',
      'print("A2A AgentCard:", card.to_well_known_json())',
    ].join('\n'),
  },
]);

const HANA_ML_EDA_IPYNB = serializeIpynb([
  {
    id: 'ml-intro',
    kind: 'markdown',
    source: [
      '# SAP HANA Cloud ML EDA & RDTClassifier',
      '',
      'Perform exploratory data analysis (`UnifiedReport`), split data (`train_test_split`), train an in-database **Random Decision Trees Classifier** (`RDTClassifier`), and visualize feature importances.',
    ].join('\n'),
  },
  {
    id: 'ml-eda',
    kind: 'code',
    source: [
      'from hdbcli import dbapi',
      'from hana_ml import dataframe as hdf',
      'from hana_ml.visualizers.unified_report import UnifiedReport',
      '',
      'conn = dbapi.connect(address="hana-eu10.hanacloud.ondemand.com", port=443, user="DBADMIN", password="")',
      'cur = conn.cursor()',
      'cur.execute("CREATE TABLE CUSTOMER_CHURN (ID INTEGER, TENURE_MO INTEGER, TICKETS INTEGER, SPEND DOUBLE, CHURNED INTEGER)")',
      'samples = [',
      '    (1, 2, 7, 120.0, 1), (2, 3, 6, 150.0, 1), (3, 1, 9, 90.0, 1), (4, 4, 5, 210.0, 1),',
      '    (5, 24, 1, 980.0, 0), (6, 36, 0, 1420.0, 0), (7, 18, 1, 860.0, 0), (8, 30, 0, 1150.0, 0),',
      '    (9, 5, 8, 160.0, 1), (10, 28, 1, 1080.0, 0),',
      ']',
      'for row in samples:',
      '    cur.execute("INSERT INTO CUSTOMER_CHURN VALUES (?, ?, ?, ?, ?)", row)',
      '',
      'cc = hdf.ConnectionContext(address="hana-eu10.hanacloud.ondemand.com", port=443, user="DBADMIN", password="")',
      'df_churn = cc.table("CUSTOMER_CHURN")',
      'print("Total records in CUSTOMER_CHURN:", df_churn.count())',
      '',
      'report = UnifiedReport(df_churn).build()',
      'report',
    ].join('\n'),
  },
  {
    id: 'ml-train',
    kind: 'code',
    source: [
      'from hana_ml.algorithms.pal.partition import train_test_split',
      'from hana_ml.algorithms.pal.trees import RDTClassifier',
      '',
      'train_df, test_df = train_test_split(df_churn, training_percentage=0.7, random_seed=42)',
      'features = ["TENURE_MO", "TICKETS", "SPEND"]',
      '',
      'rdt = RDTClassifier(n_estimators=5, max_depth=3)',
      'rdt.fit(train_df, features=features, label="CHURNED")',
      'accuracy = rdt.score(test_df, features=features, label="CHURNED")',
      'print(f"RDTClassifier test accuracy: {accuracy:.2f}")',
      '',
      'rdt.feature_importances()',
    ].join('\n'),
  },
]);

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

  /* ─── v0.2.0 CodeJam-Aligned Starters (7 new starters, 11 total) ─── */

  {
    id: 'python-notebook-kg-rag',
    runtime: 'python',
    mode: 'notebook',
    title: 'Python Notebook: SAP HANA Cloud Knowledge Graph & Vector RAG',
    subtitle: 'SPARQL 1.1 INSERT DATA + SPARQL_TABLE + COSINE_SIMILARITY + SVG Chart',
    description:
      'Interactive Jupyter notebook combining SAP HANA Cloud Knowledge Graph Engine triples, Vector Engine cosine similarity search, and inline Horizon SVG bar charts.',
    defaultFile: 'hana_kg_rag.ipynb',
    files: [
      {
        name: 'hana_kg_rag.ipynb',
        content: HANA_KG_RAG_IPYNB,
      },
    ],
  },
  {
    id: 'python-notebook-agents',
    runtime: 'python',
    mode: 'notebook',
    title: 'Python Notebook: Code-Based AI Agents (CrewAI, LangGraph & SAP RPT-1)',
    subtitle: '@tool + Crew.kickoff() + StateGraph + RPT1Client + A2A AgentCard',
    description:
      'Build code-first enterprise AI agents on SAP Business AI Platform with CrewAI tool calling, LangGraph stateful routing, SAP RPT-1 tabular predictions, and A2A AgentCard.',
    defaultFile: 'agents.ipynb',
    files: [
      {
        name: 'agents.ipynb',
        content: AI_AGENTS_IPYNB,
      },
    ],
  },
  {
    id: 'python-notebook-hana-ml',
    runtime: 'python',
    mode: 'notebook',
    title: 'Python Notebook: SAP HANA Cloud ML EDA & RDTClassifier',
    subtitle: 'UnifiedReport + train_test_split + RDTClassifier + Feature Importance',
    description:
      'In-database machine learning notebook running UnifiedReport EDA, train/test partitioning, Random Decision Trees classification, and feature-importance visualization.',
    defaultFile: 'hana_ml_eda.ipynb',
    files: [
      {
        name: 'hana_ml_eda.ipynb',
        content: HANA_ML_EDA_IPYNB,
      },
    ],
  },
  {
    id: 'cap-fiori-bookshop',
    runtime: 'cap',
    title: 'CAP + Fiori Elements Live Preview (Bookshop)',
    subtitle: 'CDS Views, @UI Annotations, Live List Report & Object Page Preview',
    description:
      'Annotated CAP OData V4 Bookshop with CDS views, @UI.HeaderInfo, @UI.LineItem, @UI.Facets, @UI.SelectionFields, and webapp/manifest.json for live SAP Fiori Elements preview.',
    defaultFile: 'srv/cat-service.cds',
    defaultRequest: {
      method: 'GET',
      path: '/odata/v4/catalog/Books',
    },
    quickEndpoints: [
      { label: 'GET Books', method: 'GET', path: '/odata/v4/catalog/Books' },
      { label: 'GET AvailableBooks View', method: 'GET', path: '/odata/v4/catalog/AvailableBooks' },
      { label: 'GET $metadata', method: 'GET', path: '/odata/v4/catalog/$metadata' },
      {
        label: 'POST New Book',
        method: 'POST',
        path: '/odata/v4/catalog/Books',
        body: '{\n  "ID": 299,\n  "title": "Clean Core Architecture",\n  "author": "SAP Developer Advocates",\n  "genre": "Engineering",\n  "stock": 42,\n  "price": 29.90\n}',
      },
    ],
    files: [
      {
        name: 'db/schema.cds',
        content: `namespace my.fiori.bookshop;

entity Books {
  key ID     : Integer;
      title  : String(111);
      author : String(111);
      genre  : String(64);
      stock  : Integer;
      price  : Decimal(9, 2);
}

view AvailableBooks as select from Books {
  key ID,
      title,
      author,
      genre,
      stock,
      price
} where stock > 0;
`,
      },
      {
        name: 'db/data/Books.csv',
        content: `ID;title;author;genre;stock;price
201;Wuthering Heights;Emily Bronte;Classic;12;11.11
207;Jane Eyre;Charlotte Bronte;Classic;11;12.34
251;The Raven;Edgar Allan Poe;Poetry;333;13.13
252;Eleonora;Edgar Allan Poe;Fiction;555;14.00
271;Catweazle;Richard Carpenter;Fantasy;22;15.50
`,
      },
      {
        name: 'srv/cat-service.cds',
        content: `using { my.fiori.bookshop as my } from '../db/schema';

service CatalogService @(path: '/odata/v4/catalog') {
  entity Books as projection on my.Books;
  @readonly
  entity AvailableBooks as projection on my.AvailableBooks;
}

annotate CatalogService.Books with @(
  UI.HeaderInfo: {
    TypeName       : 'Book',
    TypeNamePlural : 'Bookshop Catalog',
    Title          : { Value: title },
    Description    : { Value: author }
  },
  UI.SelectionFields: [ author, genre ],
  UI.LineItem: [
    { Value: ID,     Label: 'Book ID' },
    { Value: title,  Label: 'Title' },
    { Value: author, Label: 'Author' },
    { Value: genre,  Label: 'Genre' },
    { Value: stock,  Label: 'In Stock' },
    { Value: price,  Label: 'Price (EUR)' }
  ],
  UI.FieldGroup#CatalogDetails: {
    Data: [
      { Value: ID,     Label: 'Book ID' },
      { Value: title,  Label: 'Title' },
      { Value: author, Label: 'Author' },
      { Value: genre,  Label: 'Genre' }
    ]
  },
  UI.FieldGroup#InventoryPricing: {
    Data: [
      { Value: stock, Label: 'Available Stock' },
      { Value: price, Label: 'Unit Price (EUR)' }
    ]
  },
  UI.Facets: [
    {
      $Type  : 'UI.ReferenceFacet',
      ID     : 'CatalogDetailsFacet',
      Label  : 'Catalog Details',
      Target : '@UI.FieldGroup#CatalogDetails'
    },
    {
      $Type  : 'UI.ReferenceFacet',
      ID     : 'InventoryPricingFacet',
      Label  : 'Inventory & Pricing',
      Target : '@UI.FieldGroup#InventoryPricing'
    }
  ]
);
`,
      },
      {
        name: 'srv/cat-service.js',
        content: `const cds = require('@sap/cds');

module.exports = cds.service.impl(async function () {
  this.before('CREATE', 'Books', (req) => {
    if (req.data.stock !== undefined && req.data.stock < 0) {
      return req.reject(400, 'Stock cannot be negative.');
    }
  });

  this.after('READ', 'Books', (each) => {
    if (each && each.stock > 200) {
      console.log(\`High inventory title: \${each.title} (\${each.stock} units)\`);
    }
  });
});
`,
      },
      {
        name: 'webapp/manifest.json',
        content: `{
  "_version": "1.65.0",
  "sap.app": {
    "id": "sap.platform.bookshop.fiori",
    "type": "application",
    "title": "Bookshop Fiori Elements Preview",
    "description": "SAP Fiori Elements List Report and Object Page on SAP Business AI Platform",
    "dataSources": {
      "mainService": {
        "uri": "/odata/v4/catalog/",
        "type": "OData",
        "settings": {
          "odataVersion": "4.0"
        }
      }
    }
  },
  "sap.ui5": {
    "models": {
      "": {
        "dataSource": "mainService",
        "settings": {
          "synchronizationMode": "None",
          "autoExpandSelect": true
        }
      }
    }
  }
}
`,
      },
    ],
  },
  {
    id: 'cap-ai-pii-tests',
    runtime: 'cap',
    title: 'CAP AI Service (PII Masking & cds.test())',
    subtitle: 'Vector(8) Entity + @sap-ai-sdk/orchestration + Automated cds.test()',
    description:
      'CAP Node.js AI service with SAP HANA Cloud Vector(8) embeddings, SAP AI SDK orchestration PII masking, and automated unit tests powered by cds.test().',
    defaultFile: 'test/ai-service.test.js',
    defaultRequest: {
      method: 'POST',
      path: '/odata/v4/ai/askAssistant',
      body: '{\n  "prompt": "Summarize ticket for Alice Smith (alice.smith@example.com) regarding order SO-9001."\n}',
    },
    quickEndpoints: [
      { label: 'GET KnowledgeDocs', method: 'GET', path: '/odata/v4/ai/KnowledgeDocs' },
      {
        label: 'POST askAssistant (PII Mask)',
        method: 'POST',
        path: '/odata/v4/ai/askAssistant',
        body: '{\n  "prompt": "Contact Alice Smith at alice.smith@example.com about invoice INV-42."\n}',
      },
    ],
    files: [
      {
        name: 'db/schema.cds',
        content: `namespace my.ai;

entity KnowledgeDocs {
  key ID        : Integer;
      title     : String(120);
      content   : String(1000);
      embedding : Vector(8);
}
`,
      },
      {
        name: 'srv/ai-service.cds',
        content: `using { my.ai as my } from '../db/schema';

service AiAssistantService @(path: '/odata/v4/ai') {
  entity KnowledgeDocs as projection on my.KnowledgeDocs;

  @requires: 'authenticated-user'
  action askAssistant(prompt: String) returns {
    maskedPrompt : String;
    answer       : String;
    piiRedacted  : Boolean;
  };
}
`,
      },
      {
        name: 'srv/ai-service.js',
        content: `const cds = require('@sap/cds');
const { OrchestrationClient, buildDpiMaskingProvider } = require('@sap-ai-sdk/orchestration');

module.exports = cds.service.impl(async function () {
  this.on('askAssistant', async (req) => {
    const prompt = String(req.data.prompt || '').trim();
    if (!prompt) {
      return req.reject(400, 'Prompt must not be empty.');
    }

    const client = new OrchestrationClient({
      llm: { model_name: 'gpt-4o-mini' },
      templating: {
        template: [{ role: 'user', content: '{{?question}}' }],
      },
      masking: {
        masking_providers: [
          buildDpiMaskingProvider({
            method: 'anonymization',
            entities: [{ type: 'profile-email' }, { type: 'profile-phone' }],
          }),
        ],
      },
    });

    const response = await client.chatCompletion({
      inputParams: { question: prompt },
    });

    const masking = response.data.module_results.input_masking;
    const maskedPrompt = (masking.data && masking.data.masked_template) || masking.masked_template || prompt;
    const answer = response.getContent();
    const piiRedacted = maskedPrompt.includes('MASKED_');

    console.log('PII masking applied:', piiRedacted);
    return { maskedPrompt, answer, piiRedacted };
  });
});
`,
      },
      {
        name: 'test/ai-service.test.js',
        content: `const cds = require('@sap/cds');
const { GET, POST, expect } = cds.test();

describe('AiAssistantService — PII Masking & Vector Catalog', () => {
  it('rejects empty prompts with HTTP 400', async () => {
    const res = await POST('/odata/v4/ai/askAssistant', { prompt: '' });
    expect(res.status).to.equal(400);
  });

  it('masks email PII before calling SAP AI Core orchestration', async () => {
    const res = await POST('/odata/v4/ai/askAssistant', {
      prompt: 'Please email alice.smith@example.com regarding PO-5001.',
    });
    expect(res.status).to.equal(200);
    expect(res.data.piiRedacted).to.equal(true);
    expect(res.data.maskedPrompt).to.include('MASKED_EMAIL_1');
  });

  it('lists KnowledgeDocs OData entity set', async () => {
    const res = await GET('/odata/v4/ai/KnowledgeDocs');
    expect(res.status).to.equal(200);
  });
});
`,
      },
    ],
  },
  {
    id: 'platform-cli-codejam',
    runtime: 'platform',
    mode: 'terminal',
    title: 'SAP Business AI Platform Interactive CLI (btp + jq + CIS + Kyma + AEM)',
    subtitle: 'Stateful Shell with btp, cf, kubectl, aem, hana-cli, curl & jq Pipes',
    description:
      'Hands-on interactive CLI workspace for managing subaccounts, CIS entitlements, Cloud Foundry apps, Kyma runtime on SAP platform pods, and SAP Integration Suite, Advanced Event Mesh queues.',
    defaultFile: 'commands.sh',
    defaultCommand: "btp --format json list accounts/subaccount | jq '.subaccounts[].displayName'",
    files: [
      {
        name: 'commands.sh',
        content: `# SAP Business AI Platform Interactive CLI Session
# Try these piped commands in the Terminal / REPL tab!

btp --format json list accounts/subaccount | jq '.subaccounts[].displayName'
btp list accounts/entitlement
cf apps
cf services
kubectl get deployments -n ai-agents
kubectl get pods -n ai-agents
aem queues
hana-cli tables
mbt build
`,
      },
      {
        name: 'kyma-agent.yaml',
        content: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: sap-rag-agent
  namespace: ai-agents
  labels:
    app: sap-rag-agent
    platform: sap-business-ai-platform
spec:
  replicas: 2
  selector:
    matchLabels:
      app: sap-rag-agent
  template:
    metadata:
      labels:
        app: sap-rag-agent
    spec:
      containers:
        - name: agent
          image: ghcr.io/sap-samples/rag-agent:0.2.0
          ports:
            - containerPort: 8080
          env:
            - name: AI_CORE_RESOURCE_GROUP
              value: "default"
---
apiVersion: gateway.kyma-project.io/v2
kind: APIRule
metadata:
  name: sap-rag-agent-api
  namespace: ai-agents
spec:
  hosts:
    - rag-agent.c-eu10.kyma.ondemand.com
  service:
    name: sap-rag-agent
    port: 8080
  rules:
    - path: /*
      methods: ["GET", "POST"]
      jwt:
        authentications:
          - issuer: https://dev-ai.authentication.eu10.hana.ondemand.com/oauth/token
`,
      },
      {
        name: 'mta.yaml',
        content: `_schema-version: "3.2"
ID: codejam-ai-ops
version: 1.0.0
description: Multi-runtime operations sample on SAP Business AI Platform

modules:
  - name: ai-ops-srv
    type: nodejs
    path: gen/srv
    requires:
      - name: ai-ops-hana
      - name: ai-ops-auth
      - name: ai-ops-aem

resources:
  - name: ai-ops-hana
    type: com.sap.xs.hdi-container
    parameters:
      service: hana
      service-plan: hdi-shared
  - name: ai-ops-auth
    type: org.cloudfoundry.managed-service
    parameters:
      service: xsuaa
      service-plan: application
      path: ./xs-security.json
  - name: ai-ops-aem
    type: org.cloudfoundry.managed-service
    parameters:
      service: event-mesh
      service-plan: default
`,
      },
      {
        name: 'xs-app.json',
        content: `{
  "welcomeFile": "/index.html",
  "authenticationMethod": "route",
  "routes": [
    {
      "source": "^/api/agents/(.*)$",
      "target": "/api/agents/$1",
      "destination": "kyma-agent-api",
      "authenticationType": "xsuaa",
      "scope": "$XSAPPNAME.Developer"
    },
    {
      "source": "^/health$",
      "target": "/health",
      "destination": "kyma-agent-api",
      "authenticationType": "none"
    }
  ]
}
`,
      },
      {
        name: 'xs-security.json',
        content: `{
  "xsappname": "codejam-ai-ops",
  "tenant-mode": "dedicated",
  "scopes": [
    { "name": "$XSAPPNAME.Viewer", "description": "Inspect platform status" },
    { "name": "$XSAPPNAME.Developer", "description": "Invoke Kyma AI agents and Event Mesh" },
    { "name": "$XSAPPNAME.Admin", "description": "Administer subaccount services" }
  ],
  "role-templates": [
    {
      "name": "PlatformOpsAdmin",
      "scope-references": ["$XSAPPNAME.Viewer", "$XSAPPNAME.Developer", "$XSAPPNAME.Admin"]
    }
  ]
}
`,
      },
    ],
  },
  {
    id: 'mesh-event-grounding-mcp',
    runtime: 'mesh',
    title: 'Virtual Mesh: Event Mesh Real-Time Vector Grounding & MCP Gateway',
    subtitle: 'CloudEvents → SAP HANA Cloud Vector Upsert + CAP MCP tools/list & tools/call',
    description:
      'End-to-end event-driven AI mesh: publish SAP Integration Suite, Advanced Event Mesh CloudEvents to upsert SAP HANA Cloud vectors in Python and expose CAP entities via the MCP Gateway.',
    defaultFile: 'event_grounding.py',
    defaultRequest: {
      method: 'GET',
      path: '/odata/v4/catalog/SalesOrders',
    },
    quickEndpoints: [
      { label: 'GET SalesOrders', method: 'GET', path: '/odata/v4/catalog/SalesOrders' },
      {
        label: 'POST approveOrder',
        method: 'POST',
        path: '/odata/v4/catalog/approveOrder',
        body: '{\n  "orderId": "SO-9001"\n}',
      },
      { label: 'GET Health', method: 'GET', path: '/health' },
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
      "destination": "cap-bookshop",
      "authenticationType": "xsuaa",
      "scope": "$XSAPPNAME.Viewer"
    },
    {
      "source": "^/mcp/(.*)$",
      "target": "/mcp/$1",
      "destination": "cap-bookshop",
      "authenticationType": "xsuaa",
      "scope": "$XSAPPNAME.Developer"
    },
    {
      "source": "^/health$",
      "target": "/health",
      "destination": "cap-bookshop",
      "authenticationType": "none"
    }
  ]
}
`,
      },
      {
        name: 'xs-security.json',
        content: `{
  "xsappname": "event-mesh-mcp",
  "tenant-mode": "dedicated",
  "scopes": [
    { "name": "$XSAPPNAME.Viewer", "description": "Read sales orders and grounded vectors" },
    { "name": "$XSAPPNAME.Developer", "description": "Invoke MCP tools and publish CloudEvents" },
    { "name": "$XSAPPNAME.Admin", "description": "Full mesh administration" }
  ],
  "role-templates": [
    {
      "name": "EventMeshMcpAdmin",
      "scope-references": ["$XSAPPNAME.Viewer", "$XSAPPNAME.Developer", "$XSAPPNAME.Admin"]
    }
  ]
}
`,
      },
      {
        name: 'db/schema.cds',
        content: `namespace my.eventmesh;

entity SalesOrders {
  key orderId  : String(32);
      customer : String(120);
      amount   : Decimal(11, 2);
      currency : String(3);
      status   : String(32);
}
`,
      },
      {
        name: 'srv/cat-service.cds',
        content: `using { my.eventmesh as my } from '../db/schema';

@mcp.name: 'sales-order-mcp'
service CatalogService @(path: '/odata/v4/catalog') {
  @mcp.tool: true
  @requires: 'authenticated-user'
  entity SalesOrders as projection on my.SalesOrders;

  @mcp.tool: true
  @requires: ['admin', 'developer']
  action approveOrder(orderId: String) returns {
    orderId : String;
    status  : String;
  };
}
`,
      },
      {
        name: 'srv/cat-service.js',
        content: `const cds = require('@sap/cds');

module.exports = cds.service.impl(async function () {
  const { SalesOrders } = this.entities;

  this.on('approveOrder', async (req) => {
    const { orderId } = req.data;
    if (!orderId) return req.reject(400, 'orderId is required.');
    await UPDATE(SalesOrders).set({ status: 'APPROVED' }).where({ orderId });
    console.log(\`Approved SalesOrder \${orderId} and emitted CloudEvent.\`);
    return { orderId, status: 'APPROVED' };
  });
});
`,
      },
      {
        name: 'event_grounding.py',
        content: `"""Event Mesh subscriber that embeds incoming CloudEvents into SAP HANA Cloud Vector Engine."""
import json
import os
from hdbcli import dbapi
from gen_ai_hub.proxy.native.openai import embeddings

# subscribe: sap/s4/>

raw_event = os.environ.get("EVENT_JSON")
event = json.loads(raw_event) if raw_event else {
    "topic": "sap/s4/order/created",
    "data": {"orderId": "SO-9001", "customer": "ACME GmbH", "amount": 14500, "currency": "EUR"},
}
data = event.get("data", {})
order_id = data.get("orderId", "SO-9001")
summary = f"Sales order {order_id} for {data.get('customer', 'Enterprise Customer')} amount {data.get('amount', 0)} {data.get('currency', 'EUR')}"

vec = embeddings.create(model_name="text-embedding-3-small", input=summary).data[0].embedding
vec_lit = "[" + ",".join(f"{v:.4f}" for v in vec[:8]) + "]"

conn = dbapi.connect(address="hana-eu10.hanacloud.ondemand.com", port=443, user="DBADMIN", password="")
cur = conn.cursor()
cur.execute(
    "INSERT INTO SAP_DOCS_VECTORS (ID, TITLE, CONTENT, EMBEDDING) VALUES (?, ?, ?, TO_REAL_VECTOR(?))",
    (901, f"Order {order_id}", summary, vec_lit),
)
print(f"Grounded CloudEvent {order_id} into SAP_DOCS_VECTORS (dims={len(vec)})")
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
