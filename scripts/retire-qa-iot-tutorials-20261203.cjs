#!/usr/bin/env node
// One-off QA maintenance authorized by the tutorial-retirement request.
// Dry-run by default; --apply adds INACTIVE markers in tutorials-hana-qa.
// --qa-space=prod selects QA hosted in prod, never the public content database.
// Prunes only the retired navigation entries/references, retains tutorial
// content/history, and honors existing redirects. The shared
// serve handler checks these markers before reading cached HTML.
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");
const { execFileSync } = require("node:child_process");
const hdb = require("hdb");

const slugs = [
  "iot-cf-consume-measures", "iot-cf-create-device-model-api",
  "iot-cf-create-user-tenant", "iot-cf-enable-iot-service",
  "iot-cf-install-curl", "iot-cf-install-openssl", "iot-cf-install-paho-client",
  "iot-cf-send-commands-mqtt", "iot-cf-send-data-mqtt", "iot-cf-send-data-rest"
];
const args = process.argv.slice(2);
assert(args.every(arg => ["--apply", "--verify", "--qa-space=dev", "--qa-space=prod"].includes(arg)), "Unknown argument");
assert(!(args.includes("--apply") && args.includes("--verify")), "Choose one mode");
assert(args.filter(arg => arg.startsWith("--qa-space=")).length <= 1, "Choose one QA deployment");
const qaSpace = args.includes("--qa-space=prod") ? "prod" : "dev";
const apply = args.includes("--apply");
const cf = (...command) => execFileSync("cf", command, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
const target = cf("target");
assert(/org:\s+tutorial-system(?:\s|$)/.test(target), "Wrong CF org");
const actor = target.match(/user:\s+(\S+)/i)?.[1];
assert(actor, "Cannot identify maintenance operator");
const initiator = "operator/" + actor + "/retire-iot-cf-20261203";
// Resolve the exact app binding without changing the shared CLI target.
const apps = JSON.parse(cf("curl", "/v3/apps?names=tutorials-srv-qa")).resources;
const matches = apps.filter(app => {
  const space = JSON.parse(cf("curl", "/v3/spaces/" + app.relationships.space.data.guid));
  const org = JSON.parse(cf("curl", "/v3/organizations/" + space.relationships.organization.data.guid));
  return space.name === qaSpace && org.name === "tutorial-system";
});
assert.equal(matches.length, 1, "Ambiguous QA deployment");
const env = JSON.parse(cf("curl", "/v3/apps/" + matches[0].guid + "/env"));
const bindings = (env.system_env_json.VCAP_SERVICES.hana || []).filter(binding => binding.name === "tutorials-hana-qa");
assert.equal(bindings.length, 1, "Missing exact QA database binding");
const credentials = bindings[0].credentials;
assert(credentials.host && credentials.user && credentials.password, "Incomplete QA binding");
assert(/^[A-Za-z0-9_]+$/.test(credentials.schema), "Invalid QA schema identifier");
const client = hdb.createClient({
  host: credentials.host, port: credentials.port,
  user: credentials.user, password: credentials.password,
  useTLS: true, ca: credentials.certificate, sslValidateCertificate: true,
  connectTimeout: 20000
});
const placeholders = slugs.map(() => "?").join(",");
const table = name => "COM_SAP_DEVELOPERS_IMS_QA_" + name;
const exec = (sql, values) => new Promise((resolve, reject) => {
  if (!values) return client.exec(sql, (err, rows) => err ? reject(err) : resolve(rows));
  client.prepare(sql, (err, statement) => {
    if (err) return reject(err);
    statement.exec(values, (queryErr, rows) => {
      statement.drop();
      queryErr ? reject(queryErr) : resolve(rows);
    });
  });
});
const finish = method => new Promise((resolve, reject) => client[method](err => err ? reject(err) : resolve()));
const timestamp = () => new Date().toISOString().replace("T", " ").replace("Z", "");
async function snapshot() {
  const metadata = await exec("SELECT ID,SLUG,STATUS,REDIRECTTO_ID,REDIRECTURL FROM " + table("TUTORIALS") + " WHERE LOWER(SLUG) IN (" + placeholders + ") ORDER BY ID", slugs);
  const otherTutorials = await exec("SELECT ID,SLUG,STATUS FROM " + table("TUTORIALS") + " WHERE SLUG IS NULL OR LOWER(SLUG) NOT IN (" + placeholders + ") ORDER BY ID", slugs);
  const files = await exec("SELECT SLUG,VERSION,CONTENTHASH FROM " + table("CONTENTFILES") + " WHERE SLUG IN (" + placeholders + ") ORDER BY SLUG,VERSION", slugs);
  const current = await exec("SELECT SLUG,SOURCEVERSION,CONTENTHASH FROM " + table("CONTENTCURRENT") + " WHERE SLUG IN (" + placeholders + ") ORDER BY SLUG", slugs);
  const history = await exec("SELECT SLUG,VERSION,ACTION,CONTENTHASH FROM " + table("CONTENTHISTORY") + " WHERE SLUG IN (" + placeholders + ") ORDER BY SLUG,VERSION", slugs);
  const manifests = await exec("SELECT VERSION,STATUS FROM " + table("CONTENTMANIFEST") + " ORDER BY VERSION");
  const active = manifests.filter(row => row.STATUS === "ACTIVE");
  assert.equal(active.length, 1, "Expected one active QA manifest");
  const navFiles = await exec("SELECT CONTENT,CONTENTHASH,SIZEBYTES,VERSION FROM " + table("CONTENTFILES") + " WHERE SLUG = '__nav__' AND VERSION = ?", [active[0].VERSION]);
  const navCurrent = await exec("SELECT CONTENT,CONTENTHASH,SIZEBYTES,SOURCEVERSION FROM " + table("CONTENTCURRENT") + " WHERE SLUG = '__nav__'");
  const navigation = [...navFiles.map(row => ({...row, storage:"CONTENTFILES"})), ...navCurrent.map(row => ({...row, storage:"CONTENTCURRENT"}))];
  for (const row of navigation) {
    assert(Buffer.isBuffer(row.CONTENT), "Navigation BLOB was not fully read");
    row.data = JSON.parse(gunzipSync(row.CONTENT).toString("utf8"));
    assert(Array.isArray(row.data.tutorials), "Invalid QA navigation format");
  }
  return {metadata, otherTutorials, files, current, history, manifests, navigation};
}
function removeRetiredReferences(value, counter) {
  if (Array.isArray(value)) return value.filter(item => {
    const retired = typeof item === "string" && slugs.includes(item);
    if (retired) counter.references++;
    return !retired;
  }).map(item => removeRetiredReferences(item, counter));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key,item]) => [key,removeRetiredReferences(item,counter)]));
  return value;
}
function cleanNavigation(row) {
  const counter = {entries:0,references:0};
  const tutorials = row.data.tutorials.filter(item => {
    const retired = slugs.includes(String(item.slug).toLowerCase());
    if (retired) counter.entries++;
    return !retired;
  });
  return {data:removeRetiredReferences({...row.data,tutorials},counter),counter};
}
function assertNavigationClean(navigation) {
  for (const row of navigation) assert.deepEqual(cleanNavigation(row).counter,{entries:0,references:0},"Retired entries/references remain in QA navigation");
}
function assertRetired(metadata) {
  for (const slug of slugs) {
    const matches = metadata.filter(row => row.SLUG.toLowerCase() === slug);
    assert(matches.length > 0, "Missing retirement marker: " + slug);
    assert(matches.every(row => row.STATUS === "INACTIVE"), "Active duplicate: " + slug);
  }
}

(async () => {
  await new Promise((resolve, reject) => client.connect(err => err ? reject(err) : resolve()));
  let transaction = false;
  try {
    await exec('SET SCHEMA "' + credentials.schema + '"');
    // Ensure this binding actually exposes QA tables before any write.
    await exec("SELECT TOP 1 ID FROM " + table("TUTORIALS"));
    if (apply) { client.setAutoCommit(false); transaction = true; }
    const before = await snapshot();
    console.log(JSON.stringify({mode:apply ? "apply" : args.includes("--verify") ? "verify" : "dry-run", target:"tutorial-system/" + qaSpace + "/tutorials-hana-qa", slugs, existingMarkers:before.metadata, storedSlugs:[...new Set([...before.files,...before.current].map(row => row.SLUG))], activeManifest:before.manifests.filter(row => row.STATUS === "ACTIVE"),navigation:before.navigation.map(row=>({storage:row.storage,...cleanNavigation(row).counter}))}));
    if (!apply) {
      if (args.includes("--verify")) { assertRetired(before.metadata); assertNavigationClean(before.navigation); }
      console.log(args.includes("--verify") ? "All ten QA retirement markers verified; no retired navigation entries/references remain." : "Dry-run complete; no database writes.");
      return;
    }
    const startedAt = timestamp();
    let inserted = 0, updated = 0;
    for (const slug of slugs) {
      const matches = before.metadata.filter(row => row.SLUG.toLowerCase() === slug);
      assert(matches.every(row => !row.REDIRECTTO_ID && !row.REDIRECTURL), "Existing redirect requires separate review: " + slug);
      if (!matches.length) {
        await exec("INSERT INTO " + table("TUTORIALS") + " (ID,SLUG,TITLE,STATUS,VISIBILITY,CREATEDAT,CREATEDBY,MODIFIEDAT,MODIFIEDBY) VALUES (?,?,?,?,?,?,?,?,?)", [randomUUID(),slug,slug,"INACTIVE","LISTED",startedAt,actor,startedAt,actor]);
        inserted++;
      } else {
        for (const row of matches.filter(row => row.STATUS !== "INACTIVE")) {
          const count = await exec("UPDATE " + table("TUTORIALS") + " SET STATUS = ?,MODIFIEDAT = ?,MODIFIEDBY = ? WHERE ID = ?", ["INACTIVE",startedAt,actor,row.ID]);
          assert.equal(count, 1, "Unexpected update count for " + slug);
          updated++;
        }
      }
    }
    const navigationChanges = [];
    for (const row of before.navigation) {
      const cleaned = cleanNavigation(row);
      if (!cleaned.counter.entries && !cleaned.counter.references) continue;
      const plain = Buffer.from(JSON.stringify(cleaned.data));
      const compressed = gzipSync(plain);
      const hash = createHash("sha256").update(plain).digest("hex");
      const versionClause = row.storage === "CONTENTFILES" ? " AND VERSION = ?" : "";
      const count = await exec("UPDATE " + table(row.storage) + " SET CONTENT = ?,CONTENTHASH = ?,SIZEBYTES = ?,COMPRESSEDBYTES = ?,MODIFIEDAT = ?,MODIFIEDBY = ? WHERE SLUG = '__nav__' AND CONTENTHASH = ?" + versionClause,[compressed,hash,plain.length,compressed.length,startedAt,actor,row.CONTENTHASH,...(row.storage === "CONTENTFILES" ? [row.VERSION] : [])]);
      assert.equal(count,1,"QA navigation changed concurrently");
      if (row.storage === "CONTENTFILES") await exec("UPDATE " + table("CONTENTMANIFEST") + " SET TOTALSIZEBYTES = TOTALSIZEBYTES + ? WHERE VERSION = ?",[plain.length - row.SIZEBYTES,row.VERSION]);
      navigationChanges.push({storage:row.storage,...cleaned.counter});
    }
    const after = await snapshot();
    assertRetired(after.metadata);
    assertNavigationClean(after.navigation);
    for (const key of ["otherTutorials","files","current","history","manifests"]) assert.deepEqual(after[key], before[key], "Unexpected change to " + key);
    const auditId = randomUUID();
    const finishedAt = timestamp();
    await exec("INSERT INTO " + table("PIPELINELOG") + " (ID,PIPELINETYPE,STATUS,STARTEDAT,FINISHEDAT,INITIATOR,SUMMARY,METADATA,CREATEDAT,CREATEDBY,MODIFIEDAT,MODIFIEDBY) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [auditId,"SCHEDULED_JOB","SUCCESS",startedAt,finishedAt,initiator,"Retired ten requested IoT tutorials in QA using inactive status markers",JSON.stringify({stage:"qa-tutorial-retirement",qaSpace,slugs,inserted,updated,navigationChanges,sourcePr:"sap-tutorials/Tutorials-Contribution#42219"}),startedAt,actor,finishedAt,actor]);
    await finish("commit");
    transaction = false;
    const verified = await snapshot();
    assertRetired(verified.metadata);
    assertNavigationClean(verified.navigation);
    console.log(JSON.stringify({result:"committed",qaSpace,inserted,updated,navigationChanges,auditId,markers:verified.metadata,contentAndHistoryPreserved:true,otherTutorialsPreserved:true}));
  } catch (err) {
    if (transaction) await finish("rollback");
    throw err;
  } finally { client.end(); }
})().catch(err => { console.error("QA retirement failed: " + err.message); process.exitCode = 1; });
