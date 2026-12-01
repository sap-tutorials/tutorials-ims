#!/usr/bin/env node
'use strict';

// Sentria CI-02: inspect YAML rather than shell text or comments. Include the
// notify templates because the installer copies them into other repositories.
const { readdirSync, readFileSync } = require('node:fs');
const { join, relative, resolve } = require('node:path');
const { LineCounter, parseDocument } = require('yaml');

const REMOTE_PIN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/;
const LOCAL_ACTION = /^\.\/[^@\s]+$/;
const DOCKER_PIN = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

function findWorkflowFiles(root) {
  const files = new Set([
    '.github/workflows/notify-qa.yml.template',
    'docs/authors/tutorial-repo-dispatch.yml',
  ]);
  for (const entry of readdirSync(join(root, '.github/workflows'), { withFileTypes: true })) {
    if (entry.isFile() && /\.ya?ml(?:\.template)?$/.test(entry.name)) {
      files.add('.github/workflows/' + entry.name);
    }
  }
  function walkActions(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walkActions(path);
      else if (/^action\.ya?ml$/.test(entry.name)) files.add(relative(root, path).replaceAll('\\', '/'));
    }
  }
  walkActions(join(root, '.github/actions'));
  return [...files].sort();
}

function checkWorkflowSource(source, file) {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { lineCounter });
  if (document.errors.length) return document.errors.map((error) => file + ': ' + error.message);
  let data;
  try {
    data = document.toJS(); // Resolve aliases before inspecting uses fields.
  } catch (error) {
    return [file + ': ' + error.message];
  }
  const errors = [];
  function inspect(object, path) {
    if (!object || !Object.hasOwn(object, 'uses')) return;
    const value = object.uses;
    const notifyTemplate = ['.github/workflows/notify-qa.yml.template', 'docs/authors/tutorial-repo-dispatch.yml'].includes(file);
    if (notifyTemplate && typeof value === 'string' && !LOCAL_ACTION.test(value) &&
        !['actions', 'sap-tutorials'].includes(value.split('/')[0].toLowerCase())) {
      errors.push(file + ': notify templates must use owned code or a GitHub platform Action; found ' + value);
    }
    if (typeof value === 'string' &&
        (REMOTE_PIN.test(value) || LOCAL_ACTION.test(value) || DOCKER_PIN.test(value))) return;
    const node = document.getIn([...path, 'uses'], true);
    const line = node?.range ? lineCounter.linePos(node.range[0]).line : 1;
    errors.push(file + ':' + line + ': ' + [...path, 'uses'].join('.') +
      ' must use a full commit SHA (or Docker sha256 digest); found ' + JSON.stringify(value));
  }
  function inspectSteps(steps, path) {
    if (Array.isArray(steps)) steps.forEach((step, index) => inspect(step, [...path, index]));
  }
  for (const [name, job] of Object.entries(data?.jobs ?? {})) {
    inspect(job, ['jobs', name]);
    inspectSteps(job?.steps, ['jobs', name, 'steps']);
  }
  if (data?.runs?.using === 'composite') inspectSteps(data.runs.steps, ['runs', 'steps']);
  return errors;
}

function checkWorkflowPins(root) {
  const files = findWorkflowFiles(root);
  const errors = files.flatMap((file) => {
    try {
      return checkWorkflowSource(readFileSync(join(root, file), 'utf8'), file);
    } catch (error) {
      return [file + ': ' + error.message];
    }
  });
  return { files, errors };
}

if (require.main === module) {
  try {
    const { files, errors } = checkWorkflowPins(resolve(__dirname, '..'));
    if (errors.length) {
      console.error(errors.join('\n'));
      process.exitCode = 1;
    } else {
      console.log('Workflow pin guard passed (' + files.length + ' workflows, templates, and action definitions).');
    }
  } catch (error) {
    console.error('Workflow pin guard failed: ' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { checkWorkflowSource, checkWorkflowPins, findWorkflowFiles };
