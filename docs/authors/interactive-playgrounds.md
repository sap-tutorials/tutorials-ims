# Interactive Playgrounds (`:::playground`)

Embed runnable, zero-backend WebAssembly sandboxes directly inside tutorial steps using the `:::playground` container directive. Learners can edit code, switch files, run queries, inspect live tables and charts, debug AppRouter routes, execute CLI commands, or launch the full standalone Fiori Horizon Web IDE — all 100% client-side in the browser with no trial account or local tooling required.

Two pure-Rust WebAssembly playground engines power the platform:

- **ABAP Cloud & CDS Playground (`runtime="abap"`, default)** — Language Version 5 (`abap_for_cloud_development`, ABAP 2611 / 2702), ABAP SQL, ABAP CDS View Entities, Managed RAP (`BDEF` + Behavior Pools + EML), ABAP Unit (`FOR TESTING`), and the `XCO_*` Cloud Library over the pre-seeded `/DMO/*` Flight Reference dataset. Standalone Web IDE: `/abap-playground/`.
- **SAP Business AI Platform Playground (`runtime="cap" | "python" | "platform" | "mesh"`)** — Multi-runtime WebAssembly sandbox covering **SAP Cloud Application Programming Model (CAP)** (CDS compiler, OData V4, JS/TS handlers, `cds.test()`, CAP REPL, Live UI5 / Fiori Elements preview), **Python 3** (SAP HANA Cloud `hdbcli` + Vector Engine + Knowledge Graph SPARQL, `hana_ml`, SAP Generative AI Hub / AI Core SDK, CrewAI, LangGraph, SAP RPT-1, and interactive **Jupyter Notebooks**), the **SAP Business AI Platform Simulator** (`btp`, `cf`, `mbt`, `kubectl`, `aem`, `hana-cli`, `curl`, `jq` CLI terminal, `mta.yaml`, `xs-app.json`, `xs-security.json`, `VCAP_SERVICES`), and the **Virtual Platform Mesh** (end-to-end multi-runtime hop tracing). Standalone Web IDE: `/platform-playground/`.

> [!NOTE]
> **Educational sandboxes — not production runtimes.** Both WebAssembly engines run deterministically in memory with compile-time hard limits on instruction fuel, heap objects, file count, source size, and DB rows. They enforce strict CSP (`script-src 'self' 'wasm-unsafe-eval'`) and require zero `SharedArrayBuffer` / COOP-COEP headers. Static `<pre><code>` fallback blocks render immediately before JavaScript hydrates, and WASM binaries are lazy-loaded only when the learner clicks **Run** or an action button.

---

## 1. Quick reference — runtimes and modes

| `runtime` | `mode` | What it runs | Inline toolbar actions | Full Web IDE |
| --- | --- | --- | --- | --- |
| `abap` *(default)* | `standard` | ABAP Cloud (v5, 2611/2702), ABAP SQL, CDS View Entities, Managed RAP, ABAP Unit | `Run (F9)`, `Data Preview (F8)`, `Pretty Printer` (`Shift+F1`), `Open in Full IDE ↗` | `/abap-playground/` |
| `cap` | `standard` | CAP CDS models, CSV seed data, Node.js / TS handlers, OData V4 CRUD & queries | `Run OData Request (F9)`, `Compile CDS (SQL/EDMX)`, HTTP method/path/body, Persona picker, `Open in Full SAP Business AI Platform Playground ↗` | `/platform-playground/` |
| `cap` | `repl` | Interactive CAP REPL (`cds >`) over workspace `.cds` & `.csv` files | Starter chips, `Tab` autocomplete, `↑`/`↓` history, Persona picker, `Clear`, `Reset Session`, Workspace Files drawer | `/platform-playground/` |
| `python` | `standard` | Python 3 scripts with `hdbcli`, `hana_ml`, `gen_ai_hub`, `ai_core_sdk`, `cfenv`, `requests` | `Run Python (F9)`, active shim badge, `Open in Full SAP Business AI Platform Playground ↗` | `/platform-playground/` |
| `python` | `notebook` | Interactive Jupyter Notebook cell stack (`.ipynb`, `# %%`, or multi-fence) | `Run All`, per-cell `Run (Shift+Enter)`, `Reset Kernel`, `+ Code Cell`, DataFrame tables & inline SVG bar/line charts | `/platform-playground/` |
| `platform` | `standard` | `btp` / `cf` / `mbt` CLI, `mta.yaml` graph & lint, AppRouter `xs-app.json` route trace, OAuth 2.0 `xs-security.json` JWTs | `Run CLI (F9)`, `Test AppRouter Route`, `Lint mta.yaml`, Persona picker | `/platform-playground/` |
| `platform` | `terminal` | Stateful interactive shell (`btp`, `cf`, `mbt`, `kubectl`, `aem`, `hana-cli`, `curl`, `jq`, and inline `cds repl`) | Starter chips, `Tab` autocomplete, `↑`/`↓` history, `Ctrl+L`, Persona picker, Workspace Files drawer | `/platform-playground/` |
| `mesh` | `standard` | End-to-end Virtual Platform Mesh (AppRouter → OAuth 2.0 → Destination → CAP → Event Mesh → Python AI / ABAP) | `Run Mesh Request (F9)`, HTTP method/path/body, Persona picker, step-by-step **Platform Mesh Hop Trace** | `/platform-playground/` |

---

## 2. Directive syntax and attributes

`:::playground` is a **container directive** wrapping one or more fenced code blocks. Put each file's name in square brackets after the fence language tag (for example, ```` ```abap [zcl_demo.abap] ```` or ```` ```cds [db/schema.cds] ````); `file=`, `title=`, and `name=` attributes on the fence info string are also recognized.

```markdown
:::playground{runtime="cap" title="Bookshop OData V4" request="GET /odata/v4/catalog/Books?$top=3" persona="viewer"}
```cds [db/schema.cds]
namespace my.bookshop;
entity Books {
  key ID : Integer;
  title  : String;
  stock  : Integer;
}
```

```cds [srv/service.cds]
using { my.bookshop as db } from '../db/schema';
service CatalogService {
  @readonly entity Books as projection on db.Books;
}
```

```csv [db/data/my.bookshop-Books.csv]
ID,title,stock
1,Clean Core with CAP,12
2,SAP HANA Cloud Vector Search,8
```
:::
```

### Complete attribute reference

| Attribute | Type | Applies to | Default | Description |
| --- | --- | --- | --- | --- |
| `title` | string | All | Runtime/mode default title | Heading displayed in the playground toolbar and carried into the Full IDE share hash. |
| `runtime` | `abap \| cap \| python \| platform \| mesh` | All | Auto-detected (fallback: `abap`) | Selects the WebAssembly runtime. Omit to auto-detect from file languages and filenames, or set explicitly to override. |
| `mode` | `standard \| notebook \| terminal \| repl` | BAIP runtimes | Auto-detected (fallback: `standard`) | Selects the inline UI mode (`notebook` for Jupyter cells, `terminal` for interactive CLI shell, `repl` for CAP REPL). |
| `entity` | string | `abap` | Auto-detected from `.ddls` or `/DMO/FLIGHT` | Target CDS View Entity or `/DMO/*` table for the **Data Preview (F8)** button. Setting `entity` shows the F8 button even when no `.ddls` file is in the workspace. |
| `unit` | boolean (`true`) | `abap` | `false` | Runs `FOR TESTING` ABAP Unit test methods automatically when the learner clicks **Run (F9)** and displays per-method `PASS` / `FAIL` badges. |
| `request` | string | `cap`, `mesh`, `platform` | Inferred from service/route | Pre-fills the HTTP method and path (e.g., `GET /odata/v4/catalog/Books?$top=3`, `POST /odata/v4/catalog/submitOrder`, or `GET /api/catalog/Books`). Omitting the verb defaults to `GET`. |
| `command` | string | `platform`, `terminal` | First command in `.sh` or `cf apps` | Pre-fills the CLI command bar (`standard`) or starter command chips (`terminal`). Supports multiple lines or `&&` / `;` chains. |
| `persona` | string | `cap`, `python`, `platform`, `mesh` | `admin` | Initial security persona (`admin`, `developer`, `viewer`, `anonymous`, or any custom role name) minted into XSUAA JWT claims and `req.user` / `@requires` checks. |

---

## 3. Auto-detection rules (filenames, runtimes, and modes)

When you omit `runtime`, `mode`, or bracketed filenames, `scripts/parsers/directives/tut-playground.ts` infers them deterministically at build time:

### Default filenames by fence language

| Fence language | Inferred filename (first / subsequent) |
| --- | --- |
| `abap` *(or untagged)* | `demo.abap` / `part_<n>.abap` |
| `ddls`, `asddls` | `zi_view.ddls.asddls` / `zi_view_<n>.ddls.asddls` |
| `bdef`, `asbdef` | `zi_view.bdef.asbdef` / `zi_view_<n>.bdef.asbdef` |
| `cds` *(ABAP CDS keywords/annotations or `runtime="abap"`)* | `zi_view.ddls.asddls` / `zi_view_<n>.ddls.asddls` |
| `cds` *(contains `service ...`)* | `srv/service.cds` / `srv/service_<n>.cds` |
| `cds` *(other CAP schema)* | `db/schema.cds` / `db/schema_<n>.cds` |
| `js`, `javascript`, `mjs`, `cjs` | `srv/service.js` / `srv/service_<n>.js` |
| `py`, `python` | `main.py` / `script_<n>.py` |
| `ipynb`, `notebook` | `notebook.ipynb` / `notebook_<n>.ipynb` |
| `md`, `markdown` | `notes.md` / `notes_<n>.md` |
| `yaml`, `yml` | `mta.yaml` / `config_<n>.yaml` |
| `json` | `xs-app.json` / `config_<n>.json` |
| `csv` | `db/data/Books.csv` / `db/data/data_<n>.csv` |
| `sh`, `bash`, `console`, `shell` | `commands.sh` / `commands_<n>.sh` |

> [!TIP]
> **Always provide explicit bracketed filenames** (for example, ```` ```csv [db/data/my.bookshop-Books.csv] ```` or ```` ```cds [zi_carrier.ddls.asddls] ````) whenever a playground has more than one file. Explicit paths keep tab labels meaningful for readers and prevent ambiguity between CAP CDS and ABAP CDS or between `package.json` and `xs-app.json`.

### Runtime auto-detection

1. An explicit `runtime="..."` attribute always wins.
2. Otherwise, the parser classifies every non-Markdown code fence into `abap`, `cap`, `python`, or `platform` (note that `package.json` counts as `cap`, while `mta.yaml`, `xs-app.json`, `xs-security.json`, `manifest.yml`, `destinations.json`, YAML, shell, and other JSON files count as `platform`).
3. **Mixed runtimes automatically upgrade to `mesh`** — for example, combining `srv/service.cds` with `xs-app.json` or combining `db/schema.cds` with `ai_worker.py` selects `runtime="mesh"`.
4. If no code files match a runtime, `mode="notebook"` defaults to `python`, `mode="terminal"` defaults to `platform`, `mode="repl"` defaults to `cap`, and everything else defaults to `abap` (100% backward-compatible with existing ABAP tutorials).

### Mode auto-detection

1. An explicit `mode="..."` attribute always wins (for example, set `mode="standard"` to keep a multi-`# %%` Python file in the single-file code editor).
2. Any `.ipynb` file or `ipynb` / `notebook` fence auto-selects `mode="notebook"`.
3. Under `runtime="python"`, any `.py` file containing two or more `# %%` cell markers (or code followed by `# %%`) auto-selects `mode="notebook"`.
4. All other playgrounds use `mode="standard"`.

---

## 4. Authoring ABAP Cloud & CDS playgrounds (`runtime="abap"`)

### Scratchpad mode vs. Strict ADT Class mode

- **Scratchpad mode** (ideal for short syntax and ABAP SQL steps): Write top-level statements directly using the implicit `out->write( ... )` console writer — no `CLASS ... DEFINITION` boilerplate needed. Learners can click **Expand to ADT Class** inside `/abap-playground/` at any time to wrap the snippet into a full `if_oo_adt_classrun` class.
- **Strict ADT Class mode** (ideal for OO, ABAP Unit, RAP behavior pools, and HTTP services): Declare a `CLASS zcl_... DEFINITION PUBLIC FINAL CREATE PUBLIC` implementing `if_oo_adt_classrun` (plus optional `FOR TESTING` local test classes).

### Pre-seeded `/DMO/*` Flight Reference dataset

Every ABAP Cloud playground starts with a clean in-memory `/DMO/*` Flight Reference database (reset on every run):

| Table / View | Seed Data |
| --- | --- |
| `/DMO/CARRIER` | 6 airlines (`LH`, `SQ`, `UA`, `JL`, `AA`, `AZ`) |
| `/DMO/CONNECTION` | 7 flight routes and distances |
| `/DMO/FLIGHT` | 10 scheduled flights with prices and currencies |
| `/DMO/AGENCY` | 4 travel agencies |
| `/DMO/CUSTOMER` | 6 passengers |
| `/DMO/TRAVEL` | 6 travel root records |
| `/DMO/BOOKING` | 9 flight bookings |
| `/DMO/I_OVERALL_STATUS_VH`, `I_CURRENCY` | Released value-help CDS views |

### Supported AFF filenames and ABAP Cloud capabilities

The compiler supports ABAP File Format (AFF) filenames across multi-file tabs:
- Classes & tests: `.abap`, `.clas.abap`, `.clas.testclasses.abap`, `.clas.locals_def.abap`, `.clas.locals_imp.abap`, `.intf.abap`
- CDS & RAP: `.ddls.asddls`, `.bdef.asbdef`, `.ddlx.asddlxs`, `.dcls.asdcls`, `.srvd.srvdsrv`, `.srvb.json`
- DDIC & messages: `.tabl.abap`, `.stru.abap`, `.dtel.json`, `.doma.json`, `.msag.json`

Key supported features you can teach interactively:
- **ABAP 2611 / 2702 syntax:** Typed literals (``string`...` ``, ``d`20271231` ``, ``t`1253` ``, ``p`19.95` ``, ``b`true` ``), native Boolean `TYPE b` (`true` / `false`), polymorphic structures (`TYPE ANY STRUCTURE CONTAINING`), `IS [NOT] COMPATIBLE WITH`, `CASE DATA TYPE OF`, `DELETE DUPLICATES` without sorting, `CALL TRANSFORMATION id OPTIONS name_handling = 'lower_camel_case'`, `CL_CSV_WRITER`, and RAP `READ ENTITIES ... WITH CHANGES`.
- **Analytical ABAP SQL:** CTEs (`WITH +cte`), Window Functions (`ROW_NUMBER()`, `RANK()`, `SUM() OVER( PARTITION BY ... )`), `CURRENCY_CONVERSION`, `UNIT_CONVERSION`, `RANGE OF`, `FOR ALL ENTRIES`, `SELECT ... FROM @lt_itab`.
- **Released Cloud Standard Library:** Full `XCO_*` Cloud Library (`xco_cp`, `xco_cp_string`, `xco_cp_time`, `xco_cp_json`, `xco_cp_xlsx`, `xco_cp_bal`, `xco_cp_call_stack`), `/ui2/cl_json`, `cl_system_uuid`, RTTI (`cl_abap_typedescr`), PCRE regex, `cl_abap_zip`, `cl_abap_context_info`.
- **Managed RAP & OData V4:** `.bdef.asbdef` (`create`, `update`, `delete`, determinations, validations, instance actions, parent–child compositions, draft), Behavior Pools (`cl_abap_behavior_handler`), EML (`MODIFY ENTITIES`, `READ ENTITIES`, `COMMIT ENTITIES`), `SRVD` OData V4 services, `DCL` access control, and `IF_HTTP_SERVICE_EXTENSION`.
- **ABAP Cloud Gatekeeper (Language Version 5):** Actively rejects classic R/3 syntax (`REPORT`, `WRITE`, `PERFORM`, `MOVE`, `TABLES`, `OCCURS`, `EXEC SQL`) with educational diagnostics and 1-click Quick Fixes, and enforces customer/local namespaces (`Z*`/`Y*`, `LCL_*`, `LTC_*`, `LHC_*`) via `CLOUD_SAP_NAMESPACE`.

### Inline ABAP examples

**1. ABAP SQL with F8 Data Preview (`entity`):**

```markdown
:::playground{title="Top EUR Flights" entity="/DMO/FLIGHT"}
```abap [top_flights.abap]
SELECT FROM /dmo/flight
  FIELDS carrier_id, connection_id, flight_date, price, currency_code
  WHERE currency_code = 'EUR'
  ORDER BY price DESCENDING
  INTO TABLE @FINAL(top_flights)
  UP TO 3 ROWS.

out->write( top_flights ).
```
:::
```

**2. Multi-file CDS View Entity + ABAP SQL consumer:**

```markdown
:::playground{title="CDS View Entity + ABAP SQL" entity="ZI_Carrier_Demo"}
```cds [zi_carrier_demo.ddls.asddls]
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Carrier Flights Demo'
define view entity ZI_Carrier_Demo
  as select from /dmo/flight as Flight
  association [1..1] to /dmo/carrier as _Carrier
    on $projection.CarrierId = _Carrier.carrier_id
{
  key Flight.carrier_id    as CarrierId,
  key Flight.connection_id as ConnectionId,
  key Flight.flight_date   as FlightDate,
      _Carrier.name        as CarrierName,
      Flight.price         as Price,
      Flight.currency_code as CurrencyCode
}
```

```abap [zcl_carrier_demo.abap]
SELECT FROM ZI_Carrier_Demo
  FIELDS CarrierId, CarrierName, Price, CurrencyCode
  ORDER BY Price DESCENDING
  INTO TABLE @FINAL(rows)
  UP TO 5 ROWS.

out->write( rows ).
```
:::
```

**3. ABAP Unit TDD exercise (`unit=true`):**

```markdown
:::playground{title="Discount Calculator Unit Tests" unit=true}
```abap [zcl_fare_calc.clas.abap]
CLASS zcl_fare_calc DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
    CLASS-METHODS apply_discount
      IMPORTING amount        TYPE p
                discount_pct  TYPE i
      RETURNING VALUE(result) TYPE p.
ENDCLASS.

CLASS zcl_fare_calc IMPLEMENTATION.
  METHOD apply_discount.
    result = amount - ( amount * discount_pct / 100 ).
  ENDMETHOD.

  METHOD if_oo_adt_classrun~main.
    out->write( |Discounted fare: { apply_discount( amount = p`500.00` discount_pct = 20 ) }| ).
  ENDMETHOD.
ENDCLASS.

CLASS ltc_fare_calc DEFINITION FINAL FOR TESTING
  DURATION SHORT RISK LEVEL HARMLESS.
  PRIVATE SECTION.
    METHODS test_twenty_percent FOR TESTING.
ENDCLASS.

CLASS ltc_fare_calc IMPLEMENTATION.
  METHOD test_twenty_percent.
    cl_abap_unit_assert=>assert_equals(
      exp = p`400.00`
      act = zcl_fare_calc=>apply_discount( amount = p`500.00` discount_pct = 20 ) ).
  ENDMETHOD.
ENDCLASS.
```
:::
```

### Full ABAP Cloud Web IDE (`/abap-playground/`) & tooling

Clicking **Open in Full IDE ↗** carries all live edits into `/abap-playground/#ws=z...` (deflate-raw + Base64URL). The standalone Web IDE adds:

- **Time-Travel ABAP Debugger (`/h`):** Clickable red gutter breakpoints, conditional breakpoints, watch expressions, reverse **Step Back**, `Step Into (F5)`, `Step Over (F6)`, `Step Out (F7)`, `Continue (F8)`, live `sy` strip, Call Stack, and **Live Uncommitted RAP Transactional Buffer** inspection.
- **Publish Service & Fiori Preview:** Mounts `SRVD` OData V4 services and `IF_HTTP_SERVICE_EXTENSION` HTTP handlers and renders an interactive SAP Fiori Elements preview from `.ddlx.asddlxs` UI annotations.
- **IDE Intelligence:** Semantic highlighting, hover type cards, context-aware autocomplete, Go to Definition (`F12`), Where-Used References, Signature Help, Workspace Find & Replace (`Ctrl+Shift+F`), Command Palette (`Ctrl+K`), and 15+ starter templates (including the full RAP100 Travel App).
- **Portability & Cloud Persistence:** 1-click **Share** permalink (safe limit 8,000 chars), **abapGit `.zip`** export & AFF import, and automatic per-user **Cloud Workspace Sync** for signed-in users (managed at `/me/#abap-sandbox` and shared with VS Code ADT).
- **AI / CLI Ecosystem:** Anonymous ADT-compatible MCP server at `https://developers.sap.com/mcp/abap` and prebuilt `abap-cloud` CLI (`check --fix --format sarif`, `fmt`, `run`, `test --format junit`, `--remote`). See [MCP Quickstart](../end-users/mcp-quickstart.md).

---

## 5. Authoring SAP Business AI Platform playgrounds (`cap`, `python`, `platform`, `mesh`)

### 5.1 CAP runtime (`runtime="cap"`) & CAP REPL (`mode="repl"`)

Use `runtime="cap"` for CDS domain models, service definitions, CSV seed data, Node.js/TypeScript handlers (`cds.service.impl`, `ApplicationService`, CQL `SELECT`/`INSERT`/`UPDATE`/`DELETE`), `@requires`/`@restrict` authorization checks, `Vector(n)` + `COSINE_SIMILARITY`, and `@sap-ai-sdk/orchestration` PII masking.

- **Inline controls:** HTTP method selector (`GET`/`POST`/`PATCH`/`PUT`/`DELETE`), editable request path, Persona selector (`admin`, `developer`, `viewer`, `anonymous`), JSON request body box (shown automatically for `POST`/`PATCH`/`PUT`), **Run OData Request (F9)**, and **Compile CDS (SQL/EDMX)** (expands SQLite DDL, SAP HANA Cloud DDL, OData V4 EDMX `$metadata`, and compiled CSN JSON).
- **Interactive CAP REPL (`mode="repl"`):** Renders a live `cds >` terminal where learners evaluate CQL queries (`SELECT.from("Books")`), inspect `cds.entities`, press `Tab` for entity-aware completions, and edit the schema in a collapsible **Workspace Files** drawer:

```markdown
:::playground{runtime="cap" mode="repl" title="CAP Interactive REPL"}
```cds [db/schema.cds]
namespace my.bookshop;
entity Books {
  key ID : Integer;
  title  : String;
  stock  : Integer;
}
```

```csv [db/data/my.bookshop-Books.csv]
ID,title,stock
1,Clean Core with CAP,12
2,SAP HANA Cloud Vector Guide,7
```
:::
```

- **Full Web IDE extras (`/platform-playground/`):** **Live UI5 / Fiori Elements Preview** (renders List Report & Object Page from `@UI.HeaderInfo`, `@UI.LineItem`, `@UI.SelectionFields`, `@UI.Facets`, `@UI.DataPoint`, `@UI.Chart`, and `@Common.ValueList` annotations with a live OData request log), **Run Tests (`cds.test`)** automated suite runner, and `cds import` for EDMX/OpenAPI JSON & YAML.

### 5.2 Python runtime (`runtime="python"`) & Jupyter Notebooks (`mode="notebook"`)

Use `runtime="python"` for Python 3 tutorials targeting SAP HANA Cloud and SAP AI Core. Built-in deterministic mock shims include:
- `hdbcli.dbapi` — in-memory SAP HANA SQL, **SAP HANA Cloud Vector Engine** (`TO_REAL_VECTOR`, `COSINE_SIMILARITY`, `L2DISTANCE`), and **SAP HANA Cloud Knowledge Graph** (`SYS.SPARQL_EXECUTE`, `SPARQL_TABLE`).
- `hana_ml` — `ConnectionContext`, `DataFrame`, `UnifiedReport`, `train_test_split`, `RDTClassifier`, `UnifiedClassification`, `HybridGradientBoostingClassifier`, `EDAVisualizer`, plus `pandas` and `numpy`.
- `gen_ai_hub` / `gen_ai_hub.orchestration_v2` / `ai_core_sdk` / `langchain_hana` — deterministic SAP Generative AI Hub OpenAI & LangChain proxies, plus **CrewAI**, **LangGraph**, **LiteLLM**, **SAP RPT-1**, and **A2A** `AgentCard`.
- `cfenv`, `sap.cf_logging`, and `requests` (routed over the Virtual Platform Mesh).

#### Authoring interactive Jupyter Notebooks (`mode="notebook"`)

Three authoring formats are supported — pick whichever is cleanest for your tutorial:

1. **Percent-format Python file (recommended — auto-detects `mode="notebook"` when 2+ cells are present):**
   Separate cells with `# %%` (code) and `# %% [markdown]` (Markdown prose):

   ```markdown
   :::playground{title="SAP HANA Cloud Vector Similarity Notebook"}
   ```python [vector_rag.py]
   # %% [markdown]
   # ## Step 1: Query SAP HANA Cloud Vector Engine
   # Run each cell with **Shift+Enter** or click **Run All**.

   # %%
   from hdbcli import dbapi
   conn = dbapi.connect(address="sandbox.hanacloud.ondemand.com", port=443)
   cur = conn.cursor()
   cur.execute("SELECT CARRIER_ID, COUNT(*) AS FLIGHTS FROM /DMO/FLIGHT GROUP BY CARRIER_ID")
   rows = cur.fetchall()
   print(f"Loaded {len(rows)} carriers")

   # %%
   for carrier, count in rows:
       print(f"{carrier}: {count} flights")
   ```
   :::
   ```

2. **Multi-fence Markdown + Python cells (requires explicit `mode="notebook"`):**
   Alternating ```` ```markdown ```` and ```` ```python ```` fences become ordered Markdown and code cells. Any non-Python/non-Markdown fences (for example, `.csv` or `.json`) are automatically attached as notebook support files readable via `open()`.
3. **Standard `.ipynb` JSON fence (auto-detects `mode="notebook"`):**
   Paste a standard `nbformat: 4` JSON payload inside ```` ```ipynb [analysis.ipynb] ```` or ```` ```notebook ````.

Notebook features available to learners:
- Per-cell **▶ Run (`Shift+Enter`)** (runs cells `0..i`, clears stale downstream outputs, and focuses the next code cell), **▶ Run All**, **↻ Reset Kernel**, **+ Code Cell**, double-click to edit Markdown cells, rich DataFrame HTML tables, and inline accessible **SVG bar & line charts**.
- To keep a Python file with `# %%` comments in the single-file code editor instead of a notebook, add `mode="standard"`.

### 5.3 SAP Business AI Platform Simulator (`runtime="platform"`) & CLI Terminal (`mode="terminal"`)

Use `runtime="platform"` to teach **SAP Business AI Platform** operations without requiring learners to provision accounts or install CLIs:

- **Simulated CLIs & shell features:** `btp` (including `--format json`, subaccounts, directories, entitlements, subscriptions, security), `cf` (`apps`, `services`, `create-service`, `create-service-key`, `push`, `bind-service`, `env`, `deploy`, with cf CLI v8 deprecation diagnostics), `mbt build` (plus inline `mta.yaml` linting), `kubectl` (**Kyma runtime on SAP platform** namespaces & deployments), `aem` (CloudEvents v1.0 Event Mesh broker), `hana-cli`, `curl`, built-in `jq` pipelines, `export`/`$VAR`/`$(...)`, VFS redirection (`>`, `>>`), and Unix filters (`grep`, `sed`, `cut`, `head`, `tail`, `wc`, `jwt`, `tr`).
- **Standard mode (`mode="standard"`):** Displays editable config tabs (`mta.yaml`, `xs-app.json`, `xs-security.json`, `destinations.json`, `commands.sh`), a CLI command bar, an AppRouter test-route input, a Persona selector, **Run CLI (F9)**, **Test AppRouter Route**, and **Lint mta.yaml**.
- **Interactive CLI Terminal mode (`mode="terminal"`):** Renders a dark interactive terminal emulator with clickable starter command chips (derived from `command="..."` and any `.sh` fences), `Tab` autocomplete, `↑`/`↓` command history, `Ctrl+L` screen clear, live prompt updates, seamless `cds repl` / `.exit` switching, and a collapsible **Workspace Files** drawer for any non-shell config files:

```markdown
:::playground{runtime="platform" mode="terminal" title="Interactive SAP Business AI Platform CLI" command="btp --format json list accounts/subaccount | jq '.subaccounts[].displayName'"}
```sh [commands.sh]
btp --format json list accounts/subaccount | jq '.subaccounts[].displayName'
cf apps
cf services
mbt build
```

```yaml [mta.yaml]
_schema-version: "3.1"
ID: bookshop-mta
version: 1.0.0
modules:
  - name: bookshop-srv
    type: nodejs
    path: gen/srv
```
:::
```

### 5.4 Virtual Platform Mesh (`runtime="mesh"`)

Use `runtime="mesh"` (or mix files from multiple runtimes — for example, `xs-app.json` + `srv/service.cds` + `ai_worker.py` — to auto-upgrade to `mesh`) to teach side-by-side extensions and end-to-end security flows:

- Traces a single HTTP request across **AppRouter → OAuth 2.0 service on SAP platform (JWT minting & scope check) → Destination service → CAP Node.js OData V4 → Event Mesh / MCP Gateway → Python AI / ABAP `/DMO/*`**. Pre-seeded destinations include `cap-bookshop` (workspace CAP OData V4 service) and `abap-flight-rap` (ABAP Cloud `/DMO/FLIGHT` OData V4).
- Renders a visual **Platform Mesh Hop Trace** showing sequence number, component, runtime, HTTP status (`200` / `401` / `403`), action, and detail for every hop, followed by the final HTTP response table and console log.
- Lets learners toggle the **Persona** selector (`admin`, `developer`, `viewer`, `anonymous`) to immediately observe how `@requires` and `xs-app.json` scopes change hop outcomes.

### 5.5 Full SAP Business AI Platform Web IDE (`/platform-playground/`)

Clicking **Open in Full SAP Business AI Platform Playground ↗** encodes the runtime, mode, active file, request, command, persona, and all edited files into `/platform-playground/#ws=z...`. The full IDE adds:
- **Runtime Switcher** (`CAP`, `Python`, `Platform`, `Mesh`) and **11+ CodeJam-aligned Starter Templates** (Bookshop OData V4, CAP + Fiori Elements Live Preview, CAP AI Service with PII Masking & `cds.test()`, Python HANA Vector RAG, Knowledge Graph SPARQL Notebook, AI Agents CrewAI/LangGraph/RPT-1 Notebook, HANA ML EDA & `RDTClassifier` Notebook, Interactive CLI CodeJam, Event Mesh Real-Time Vector Grounding & MCP Gateway).
- **Output Dock Tabs:** Console, HTTP/OData, Live UI5/Fiori Preview, CDS Artifacts (SQLite/HANA DDL, EDMX, CSN), Tests (`cds.test()`), Terminal, Platform Cockpit (topology, `VCAP_SERVICES`, MTA graph, route trace, JWT), Mesh Hop Trace, and Event Mesh / Audit Log.
- **Share & Export:** Compressed `#ws=z...` share links (8,000-char safe limit; 1 MiB decompressed cap) and **Export `.zip`** for opening directly in SAP Business Application Studio or VS Code.

---

## 6. Plain-text / AI agent output and pairing with `rules.vr`

### How AI agents and `.md` endpoints see `:::playground`

Every `:::playground` block implements a plain-text `toText()` projection used by `/tutorials/<slug>.md`, downloadable `/tutorials/<slug>/skill` bundles, and `/mcp/search` tools:
- The directive outputs the raw source code of each embedded file separated by blank lines so AI coding agents receive clean, copyable source without HTML wrapper chrome.

### Pairing playgrounds with `rules.vr` validation

Interactive playgrounds work naturally alongside server-side quizzes and code checks in `tutorials/<slug>/rules.vr`:

- **`[VALIDATE_N]`** — Ask learners to run or modify the playground (for example, changing a filter, switching `persona` from `admin` to `viewer`, or running a `btp` / `cf` command) and verify the resulting output value or HTTP status code.
- **`[CODECHECK_N]`** — Give learners a starter sandbox in the final step (for example, `:::playground{title="Step 6: Your Solution"}`) where they can test and iterate in WebAssembly before pasting their working solution into `[CODECHECK_N]` for AI grading.

---

## 7. Sandbox limits and authoring best practices

### Compile-time sandbox ceilings

| Limit | ABAP Cloud Playground | SAP Business AI Platform Playground |
| --- | --- | --- |
| Max workspace files | `20` files (`SANDBOX_LIMIT_FILES`) | Bounded by total source size |
| Max workspace source size | `256 KiB` (`SANDBOX_LIMIT_SIZE`) | `512 KiB` (files + notebook cells combined) |
| Max notebook cells | — | `200` cells (`MAX_NOTEBOOK_CELLS`) |
| Max `$batch` sub-requests | — | `50` (nested `$batch` rejected with `HTTP 400`) |
| Max CLI history / command steps | — | `250` history entries / `500` steps (`jq` depth `32`, output `128 KiB`) |
| Max VM fuel | `250,000` default (`1,000,000` hard cap) | Fuel-capped deterministic VM |
| Max DB table rows / preview rows | `5,000` rows / `500` preview rows | In-memory seeded relational & vector stores |
| Share URL safe length | `8,000` characters (export `.zip` above) | `8,000` characters (`1 MiB` decompression cap) |

### Best practices checklist

1. **Test every snippet before opening your PR.** Paste multi-file examples into `/abap-playground/` or `/platform-playground/` (or preview on `/tutorials-qa/<slug>`) to verify zero compiler diagnostics, expected output, and clean Data Preview / OData results.
2. **Always label multi-file fences with explicit paths.** Write ```` ```cds [db/schema.cds] ```` and ```` ```cds [zi_flight.ddls.asddls] ```` so tabs are readable and auto-detection never misclassifies ABAP CDS vs. CAP CDS.
3. **Keep each step focused.** Put 1–3 short files per inline `:::playground` block (5–40 lines each) and point learners to **Open in Full IDE ↗** for larger multi-file explorations.
4. **Stay clean-core and lint-clean.** In ABAP blocks, use Language Version 5 syntax and customer namespaces (`Z*`/`Y*`/`LCL_*`/`LTC_*`). In Platform CLI blocks, avoid deprecated `cf` CLI v7 flags (`--hostname`, `--no-route`).
5. **Follow every playground with a `> [!RESULT]` callout.** State the exact rows, status code, or console output the learner should see after pressing `F9` so readers know immediately when their edit succeeded.

---

## 8. Live examples and meta-tutorials

### Authoring meta-tutorials (in `mission-tutorial-authoring`)

- [Embed Interactive ABAP Cloud and CDS Playgrounds](https://developers.sap.com/tutorials/directive-abap-playground) (`directive-abap-playground`) — live walkthrough of Scratchpad, `/DMO/*` Data Preview, multi-file CDS View Entities, ABAP Unit (`unit=true`), and Full Web IDE integration.
- [Embed Interactive SAP Business AI Platform Playgrounds](https://developers.sap.com/tutorials/directive-platform-playground) (`directive-platform-playground`) — live walkthrough of CAP OData V4, CAP REPL, Python Jupyter Notebooks, Interactive CLI Terminal, Platform Simulator, and Virtual Platform Mesh.

### Published learner tutorials using `:::playground`

- **ABAP Cloud:** `abap-cloud-playground-2611`, `abap-playground-cloud-beginner`, `abap-playground-cloud-intermediate`, `abap-playground-cloud-advanced`, `abap-playground-cds`, `abap-playground-oo`, `abap-playground-xco`
- **SAP Business AI Platform:** `platform-playground-cap-beginner`, `platform-playground-cap-handlers`, `platform-playground-python-hana`, `platform-playground-python-genai-rag`, `platform-playground-simulator`, `platform-playground-mesh-extension`

---

## Related

- [Writing tutorials](./writing-tutorials.md) — full Markdown, frontmatter, directive, and `rules.vr` reference.
- [Meta tutorials](./meta-tutorials.md) — the `mission-tutorial-authoring` curriculum index.
- [Code block enhancements](https://developers.sap.com/tutorials/directive-code-blocks) — static console, diff, tree, and `:::walkthrough` code blocks (when live execution is not needed).
- [MCP quickstart](../end-users/mcp-quickstart.md) — using `/mcp/abap` and the `abap-cloud` CLI with AI coding agents.
