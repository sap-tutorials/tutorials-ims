'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { target, requireBoundary } = require('../app/identity-canary/boundary.cjs');
const root = path.resolve(__dirname, '..');
const appDir = 'app/identity-canary';
const sourceInputs = [appDir, 'mta-identity-canary.yaml', 'scripts/check-identity-canary.cjs',
  'scripts/deploy-identity-canary.cjs', 'scripts/smoke-identity-canary.cjs',
  'deploy/identity-canary/deploy-watcher.yaml'];
const appFiles = ['boundary.cjs', 'server.cjs', 'package.json', 'package-lock.json',
  'xs-app.json', 'xs-security.json', 'public/index.html', 'private/verified.html'];

function checkCfConfig(config) {
  requireBoundary(config && config.Target === target.cfApi
    && config.OrganizationFields?.GUID === target.orgId
    && config.OrganizationFields?.Name === target.orgName
    && config.SpaceFields?.GUID === target.spaceId
    && config.SpaceFields?.Name === target.spaceName);
}

function checkDescriptor(mta, security, deployed = false) {
  requireBoundary(mta && mta.ID === target.xsappname && mta.version === '1.0.0'
    && mta.modules?.length === 1 && mta.resources?.length === 1);
  requireBoundary(Object.keys(mta).sort().join(',') === 'ID,_schema-version,modules,resources,version');
  const app = mta.modules[0], service = mta.resources[0];
  requireBoundary(Object.keys(app).sort().join(',') === (deployed
    ? 'name,parameters,path,properties,requires,type'
    : 'build-parameters,name,parameters,path,properties,requires,type'));
  requireBoundary(Object.keys(service).sort().join(',') === 'name,parameters,type');
  requireBoundary(app.name === target.appName && ['nodejs', 'javascript.nodejs'].includes(app.type)
    && app.requires?.length === 1 && app.requires[0].name === target.serviceName
    && Object.keys(app.requires[0]).length === 1 && !app.provides
    && isDeepStrictEqual(app.properties, { NODE_ENV: 'production', DYNAMIC_IDENTITY_PROVIDER: 'true' })
    && isDeepStrictEqual(app.parameters, { memory: '256M', 'disk-quota': '512M', instances: 1,
      buildpack: 'nodejs_buildpack', stack: 'cflinuxfs5', routes: [{ route: target.host }] }));
  requireBoundary(service.name === target.serviceName
    && service.type === 'org.cloudfoundry.managed-service' && !service.requires
    && !service.properties && !service.active
    && service.parameters.service === 'xsuaa' && service.parameters['service-plan'] === 'application'
    && service.parameters['service-name'] === target.serviceName);
  if (!deployed) {
    requireBoundary(app.path === appDir && service.parameters.path === appDir + '/xs-security.json');
    requireBoundary(isDeepStrictEqual(app['build-parameters'], {
      builder: 'custom', commands: ['npm ci --omit=dev --ignore-scripts --no-audit --no-fund'],
      ignore: ['node_modules/', 'default-env.json', 'default-services.json', '.env']
    }));
    requireBoundary(Object.keys(service.parameters).sort().join(',') === 'path,service,service-name,service-plan');
  } else {
    requireBoundary(app.path === target.appName
      && service.parameters.path === appDir + '/xs-security.json');
    requireBoundary(Object.keys(service.parameters).sort().join(',') === 'path,service,service-name,service-plan');
  }
  requireBoundary(Object.keys(security).sort().join(',') === 'oauth2-configuration,role-collections,role-templates,scopes,tenant-mode,xsappname');
  requireBoundary(security.xsappname === target.xsappname && security['tenant-mode'] === 'dedicated'
    && isDeepStrictEqual(security.scopes, [{name: '$XSAPPNAME.CanaryAccess', description: 'Access the DEV identity verification page'}])
    && security['role-templates']?.length === 1 && security['role-collections']?.length === 1
    && security['role-templates'][0].name === 'CanaryAccess'
    && security['role-collections'][0].name === 'Tutorials DEV Identity Canary'
    && Object.keys(security['role-templates'][0]).sort().join(',') === 'description,name,scope-references'
    && Object.keys(security['role-collections'][0]).sort().join(',') === 'description,name,role-template-references'
    && isDeepStrictEqual(security['role-templates'][0]['scope-references'], ['$XSAPPNAME.CanaryAccess'])
    && isDeepStrictEqual(security['role-collections'][0]['role-template-references'], ['$XSAPPNAME.CanaryAccess'])
    && isDeepStrictEqual(security['oauth2-configuration'], {
      'redirect-uris': ['https://' + target.host + '/login/callback']
    }) && !security['authorities'] && !security['foreign-scope-references']);
}

function readSource() {
  const yaml = require('yaml');
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const security = JSON.parse(read(appDir + '/xs-security.json'));
  checkDescriptor(yaml.parse(read('mta-identity-canary.yaml')), security);
  const pkg = JSON.parse(read(appDir + '/package.json'));
  requireBoundary(isDeepStrictEqual(pkg.dependencies, { '@sap/approuter': '23.3.0' })
    && pkg.engines.node === '22.x' && pkg.scripts.start === 'node server.cjs');
  const lock = JSON.parse(read(appDir + '/package-lock.json'));
  requireBoundary(lock.packages['node_modules/@sap/approuter'].version === '23.3.0');
  return { security };
}

function readZip(input) {
  const yauzl = require('yauzl');
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(input, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const files = new Map();
      let total = 0;
      zip.on('error', reject);
      zip.on('entry', entry => {
        if (entry.fileName.endsWith('/')) return zip.readEntry();
        if (files.has(entry.fileName) || entry.uncompressedSize > 20 * 1024 * 1024
          || (total += entry.uncompressedSize) > 40 * 1024 * 1024) {
          zip.close(); return reject(new Error('Canary archive rejected.'));
        }
        zip.openReadStream(entry, (error, stream) => {
          if (error) return reject(error);
          const chunks = [];
          stream.on('data', chunk => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => { files.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
        });
      });
      zip.on('end', () => resolve(files));
      zip.readEntry();
    });
  });
}

async function checkArchive(archive) {
  const { security } = readSource();
  const files = await readZip(fs.readFileSync(archive));
  const manifest = files.get('META-INF/MANIFEST.MF')?.toString();
  requireBoundary(typeof manifest === 'string');
  const sections = manifest.replace(/\r/g, '').trim().split(/\n\n+/).slice(1);
  const expected = new Map([
    [target.appName + '/data.zip', { 'MTA-Module': target.appName, 'Content-Type': 'application/zip' }],
    [appDir + '/xs-security.json', { 'MTA-Resource': target.serviceName, 'Content-Type': 'application/json' }],
    ['META-INF/mtad.yaml', { 'Content-Type': 'text/plain' }]
  ]);
  requireBoundary(sections.length === expected.size);
  for (const section of sections) {
    const headers = {};
    for (const line of section.split('\n')) {
      const separator = line.indexOf(': ');
      requireBoundary(separator > 0 && !Object.hasOwn(headers, line.slice(0, separator)));
      headers[line.slice(0, separator)] = line.slice(separator + 2);
    }
    const name = headers.Name; delete headers.Name;
    requireBoundary(expected.has(name) && isDeepStrictEqual(headers, expected.get(name)));
    expected.delete(name);
  }
  const yaml = require('yaml');
  const descriptor = yaml.parse(files.get('META-INF/mtad.yaml')?.toString());
  checkDescriptor(descriptor, security, true);
  requireBoundary(files.has(target.appName + '/data.zip'));
  requireBoundary(files.get(appDir + '/xs-security.json')?.equals(
    fs.readFileSync(path.join(root, appDir, 'xs-security.json'))));
  const packaged = await readZip(files.get(target.appName + '/data.zip'));
  requireBoundary(packaged.size === appFiles.length);
  for (const file of appFiles) {
    requireBoundary(packaged.get(file)?.equals(fs.readFileSync(path.join(root, appDir, file))));
  }
  // No additional payloads (services, other apps or credential files).
  requireBoundary([...files.keys()].every(file =>
    ['META-INF/mtad.yaml', 'META-INF/MANIFEST.MF', appDir + '/xs-security.json', target.appName + '/data.zip'].includes(file)));
  return true;
}

module.exports = { root, sourceInputs, target, checkCfConfig, checkDescriptor, readSource, checkArchive };
if (require.main === module) {
  (async () => {
    if (process.argv.length === 2) {
      readSource();
      console.log('CANARY SOURCE VERIFIED');
    } else {
      requireBoundary(process.argv.length === 4 && process.argv[2] === '--archive');
      await checkArchive(process.argv[3]);
      console.log('CANARY ARCHIVE VERIFIED');
    }
  })().catch(() => {
    console.error('CANARY BOUNDARY REJECTED; source configuration details withheld.');
    process.exitCode = 1;
  });
}
