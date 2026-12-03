#!/usr/bin/env node
// One-off QA maintenance authorized by the tutorial-retirement request.
// Dry-run by default; --apply adds INACTIVE markers in tutorials-hana-qa.
// Retains stored content/history and honors existing redirects. The shared
// serve handler checks these markers before reading cached HTML.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const hdb = require("hdb");

const slugs = [
  "iot-cf-consume-measures", "iot-cf-create-device-model-api",
  "iot-cf-create-user-tenant", "iot-cf-enable-iot-service",
  "iot-cf-install-curl", "iot-cf-install-openssl", "iot-cf-install-paho-client",
  "iot-cf-send-commands-mqtt", "iot-cf-send-data-mqtt", "iot-cf-send-data-rest"
];
const args = process.argv.slice(2);
assert(args.every(arg => ["--apply", "--verify"].includes(arg)), "Unknown argument");
assert(!(args.includes("--apply") && args.includes("--verify")), "Choose one mode");
const apply = args.includes("--apply");
const cf = (...command) => execFileSync("cf", command, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
const target = cf("target");
assert(/org:\s+tutorial-system(?:\s|$)/.test(target), "Wrong CF org");
assert(/space:\s+dev(?:\s|$)/.test(target), "Wrong CF space");
const actor = target.match(/user:\s+(\S+)/i)?.[1];
assert(actor, "Cannot identify maintenance operator");
const initiator = "operator/" + actor + "/retire-iot-cf-20261203";
const keyOutput = cf("service-key", "tutorials-hana-qa", "tutorials-hana-qa-key");
const parsed = JSON.parse(keyOutput.slice(keyOutput.indexOf("{")));
const credentials = parsed.credentials || parsed;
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
  return {metadata, otherTutorials, files, current, history, manifests};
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
    console.log(JSON.stringify({mode:apply ? "apply" : args.includes("--verify") ? "verify" : "dry-run", target:"tutorial-system/dev/tutorials-hana-qa", slugs, existingMarkers:before.metadata, storedSlugs:[...new Set([...before.files,...before.current].map(row => row.SLUG))], manifests:before.manifests}));
    if (!apply) {
      if (args.includes("--verify")) assertRetired(before.metadata);
      console.log(args.includes("--verify") ? "All ten QA retirement markers verified." : "Dry-run complete; no database writes.");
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
    const after = await snapshot();
    assertRetired(after.metadata);
    for (const key of ["otherTutorials","files","current","history","manifests"]) assert.deepEqual(after[key], before[key], "Unexpected change to " + key);
    const auditId = randomUUID();
    const finishedAt = timestamp();
    await exec("INSERT INTO " + table("PIPELINELOG") + " (ID,PIPELINETYPE,STATUS,STARTEDAT,FINISHEDAT,INITIATOR,SUMMARY,METADATA,CREATEDAT,CREATEDBY,MODIFIEDAT,MODIFIEDBY) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [auditId,"SCHEDULED_JOB","SUCCESS",startedAt,finishedAt,initiator,"Retired ten requested IoT tutorials in QA using inactive status markers",JSON.stringify({stage:"qa-tutorial-retirement",slugs,inserted,updated,sourcePr:"sap-tutorials/Tutorials-Contribution#42219"}),startedAt,actor,finishedAt,actor]);
    await finish("commit");
    transaction = false;
    const verified = await snapshot();
    assertRetired(verified.metadata);
    console.log(JSON.stringify({result:"committed",inserted,updated,auditId,markers:verified.metadata,contentAndHistoryPreserved:true,otherTutorialsPreserved:true}));
  } catch (err) {
    if (transaction) await finish("rollback");
    throw err;
  } finally { client.end(); }
})().catch(err => { console.error("QA retirement failed: " + err.message); process.exitCode = 1; });
