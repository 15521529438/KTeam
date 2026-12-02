#!/usr/bin/env node
// Prepare the local Docker-backed service setup for KTeam:
//   1. verify the pinned kswarm / intent-broker revisions and stage build contexts,
//   2. generate docker/.env with per-installation tokens (kept, never rotated here),
//   3. point the local KTeam data directory at the published loopback ports.
//
// The KTeam host and desktop app keep running on the host. Only the two upstream
// services are containerized, because the host transport (unix socket / Windows
// named pipe) and the loopback-only upstream rule do not cross a container
// boundary.
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {extractPinnedArchive} from './pinned-archive.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dockerRoot = join(repoRoot, 'docker');
const envFile = join(dockerRoot, '.env');
const skipHost = process.argv.includes('--no-host');

const sourcePaths = {
  'intent-broker': ['src', 'scripts', 'package.json', 'package-lock.json', 'LICENSE', 'adapters'],
  kswarm: ['src', 'scripts', 'package.json', 'package-lock.json', 'LICENSE'],
};
const revisionOf = name => {
  const lock = JSON.parse(readFileSync(join(repoRoot, 'sources.lock.json'), 'utf8'));
  const source = lock.sources.find(item => item.name === name);
  if (!source) throw new Error('sources.lock.json is missing ' + name);
  return source.revision;
};
const repoOf = name => {
  const configured = name === 'kswarm' ? process.env.KSWARM_REPO : process.env.INTENT_BROKER_REPO;
  return resolve(configured || join(repoRoot, '..', name));
};
const git = (repo, args) => execFileSync('git', args, {cwd: repo, maxBuffer: 64 * 1024 * 1024});

function prepareContexts() {
  const buildRoot = join(dockerRoot, 'build');
  rmSync(buildRoot, {recursive: true, force: true});
  mkdirSync(buildRoot, {recursive: true});
  for (const name of Object.keys(sourcePaths)) {
    const revision = revisionOf(name);
    const repo = repoOf(name);
    try {
      git(repo, ['cat-file', '-e', revision + '^{commit}']);
    } catch {
      throw new Error(`Cannot find ${revision} in ${repo}. Clone ${name} next to KTeam or set ` +
        (name === 'kswarm' ? 'KSWARM_REPO' : 'INTENT_BROKER_REPO') + '.');
    }
    const paths = sourcePaths[name].filter(path => existsSync(join(repo, path)));
    const archive = git(repo, ['archive', '--format=tar', revision, '--', ...paths]);
    const target = join(buildRoot, name);
    mkdirSync(target, {recursive: true});
    extractPinnedArchive(archive, target);
    copyFileSync(join(dockerRoot, 'Dockerfile'), join(target, 'Dockerfile'));
    console.log(`staged ${name}@${revision.slice(0, 12)} -> docker/build/${name}`);
  }
}

function readEnvFile() {
  if (!existsSync(envFile)) return {};
  const values = {};
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

function port(value, fallback) {
  const parsed = Number(value ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65535 || String(parsed) !== String(value ?? fallback)) {
    throw new Error('invalid port: ' + (value ?? fallback));
  }
  return parsed;
}

function prepareEnvironment() {
  const previous = readEnvFile();
  const brokerPort = port(process.env.KTEAM_BROKER_PORT ?? previous.KTEAM_BROKER_PORT, 8801);
  const kswarmPort = port(process.env.KTEAM_KSWARM_PORT ?? previous.KTEAM_KSWARM_PORT, 8802);
  const values = {
    KTEAM_BROKER_PORT: String(brokerPort),
    KTEAM_KSWARM_PORT: String(kswarmPort),
    KTEAM_BROKER_TOKEN: previous.KTEAM_BROKER_TOKEN || randomBytes(32).toString('base64url'),
    KTEAM_KSWARM_TOKEN: previous.KTEAM_KSWARM_TOKEN || randomBytes(32).toString('base64url'),
  };
  writeFileSync(envFile, Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', {mode: 0o600});
  console.log('wrote docker/.env (local tokens, mode 600)');
  return values;
}
function writePrivateFile(path, value) {
  if (existsSync(path)) {
    if (readFileSync(path, 'utf8').trim() === value) return;
    writeFileSync(path, value + '\n');
    return;
  }
  writeFileSync(path, value + '\n', {flag: 'wx', mode: 0o600});
}

async function configureHost(env) {
  if (skipHost) {
    console.log('skipped host configuration (--no-host)');
    return;
  }
  const buildFile = join(repoRoot, 'dist', 'src', 'service', 'config.js');
  if (!existsSync(buildFile)) throw new Error('Run npm run build first (dist/src/service/config.js is missing).');
  // Import KTeam's own private-directory and config writers so the host gets the
  // same ACL/permission checks as a desktop-managed installation.
  const configModule = await import(pathToFileURL(buildFile).href);
  const root = configModule.dataRoot();
  configModule.ensurePrivateRoot(root);
  const brokerUrl = `http://127.0.0.1:${env.KTEAM_BROKER_PORT}`;
  const kswarmUrl = `http://127.0.0.1:${env.KTEAM_KSWARM_PORT}`;
  const brokerTokenFile = join(root, 'docker-broker.token');
  const kswarmTokenFile = join(root, 'docker-kswarm.token');
  writePrivateFile(brokerTokenFile, env.KTEAM_BROKER_TOKEN);
  writePrivateFile(kswarmTokenFile, env.KTEAM_KSWARM_TOKEN);

  const configFile = join(root, 'config.json');
  if (existsSync(configFile)) {
    const current = JSON.parse(readFileSync(configFile, 'utf8'));
    const expected = {brokerUrl, kswarmUrl, brokerTokenFile, kswarmTokenFile};
    const matches = Object.entries(expected).every(([key, value]) => current[key] === value);
    if (!matches) {
      throw new Error(
        'Existing ' + configFile + ' already points at different services or is desktop-managed. ' +
        'Back it up and remove it, then rerun (the setup never rewrites an existing installation).'
      );
    }
  } else {
    configModule.initConfig(root, {version: 1, brokerUrl, kswarmUrl, brokerTokenFile, kswarmTokenFile});
  }
  for (const client of configModule.CLIENTS) {
    const file = join(root, client + '.token');
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64url') + '\n', {flag: 'wx', mode: 0o600});
    configModule.clientToken(root, client);
  }
  configModule.privateRead(brokerTokenFile);
  configModule.privateRead(kswarmTokenFile);
  console.log(`configured ${configFile} -> ${brokerUrl}, ${kswarmUrl}`);
}

prepareContexts();
const env = prepareEnvironment();
await configureHost(env);
console.log('\nNext:');
console.log('  docker compose -f docker/compose.yaml up -d --build');
console.log('  npm run build && node dist/src/cli.js doctor');
