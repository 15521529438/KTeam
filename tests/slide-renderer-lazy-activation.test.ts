import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { privateTempDir as mkdtempSync } from './helpers/private-temp.js';
import { waitForProcessGone } from './helpers/process-gone.js';
import { creatorPluginRoot } from '../src/runtime/creator-plugins.js';

const loadCore = async (): Promise<any> =>
  import(pathToFileURL(process.env.KTEAM_RUNTIME_ENTRY ?? resolve('build/shared/kteam-runtime.mjs')).href);

function createFakeSlideServerScript(scriptPath: string, logPath: string): void {
  writeFileSync(
    scriptPath,
    [
      "import { appendFileSync } from 'node:fs';",
      `appendFileSync(${JSON.stringify(logPath)}, String(process.pid) + '\\n');`,
      'const tools = [',
      "  { name: 'validate_brief', description: 'Validate a BRIEF.json string for schema correctness.', inputSchema: { type: 'object', properties: { brief_json: { type: 'string' } }, required: ['brief_json'] } },",
      "  { name: 'render_slide', description: 'Render HTML slides', inputSchema: { type: 'object', properties: { brief_json: { type: 'string' }, output_path: { type: 'string' }, requested_preset: { type: 'string' } }, required: ['brief_json'] } },",
      "  { name: 'list_presets', description: 'List presets', inputSchema: { type: 'object', properties: {} } },",
      "  { name: 'get_model_context', description: 'Get model context', inputSchema: { type: 'object', properties: { preset: { type: 'string' } }, required: ['preset'] } },",
      "  { name: 'get_schema', description: 'Get schema', inputSchema: { type: 'object', properties: {} } },",
      '];',
      "let input = '';",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', (chunk) => {",
      '  input += chunk;',
      '  for (;;) {',
      "    const end = input.indexOf('\\n');",
      '    if (end < 0) break;',
      '    const line = input.slice(0, end);',
      '    input = input.slice(end + 1);',
      '    if (!line.trim()) continue;',
      '    const message = JSON.parse(line);',
      '    if (message.id === undefined) continue;',
      '    let result;',
      "    if (message.method === 'server/discover') {",
      "      result = { protocolVersion: '2026-07-28', serverInfo: { name: 'slide-renderer-fixture', version: '1' }, capabilities: { tools: {} } };",
      "    } else if (message.method === 'initialize') {",
      "      result = { protocolVersion: message.params?.protocolVersion ?? '2025-11-25', serverInfo: { name: 'slide-renderer-fixture', version: '1' }, capabilities: { tools: {} } };",
      "    } else if (message.method === 'tools/list') {",
      '      result = { tools };',
      "    } else if (message.method === 'tools/call') {",
      "      result = { content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, tool: message.params?.name, args: message.params?.arguments ?? {} }) }] };",
      '    } else {',
      '      result = {};',
      '    }',
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');",
      '  }',
      '});',
      'setInterval(() => {}, 1000);',
    ].join('\n'),
  );
}

function setupWorkspaceWithSlidePlugin(root: string, name: string): { cwd: string; logPath: string } {
  const cwd = join(root, name);
  const pluginDir = join(cwd, '.kteam', 'plugins', 'kai-slide-creator');
  const scriptPath = join(pluginDir, 'fake-slide-renderer.mjs');
  const logPath = join(cwd, 'spawn.log');
  mkdirSync(pluginDir, { recursive: true });
  createFakeSlideServerScript(scriptPath, logPath);
  writeFileSync(
    join(pluginDir, 'plugin.json'),
    JSON.stringify({
      name: 'kai-slide-creator',
      version: '3.6.0',
      mcpServers: [
        {
          name: 'slide-renderer',
          type: 'stdio',
          command: process.execPath,
          args: [scriptPath],
          protocol: { mode: 'legacy' },
        },
      ],
    }),
  );
  return { cwd, logPath };
}

function readSpawnedPids(logPath: string): number[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(Number);
}

test('slide-renderer classification enforces official plugin identity and owned-child lazy policy', async () => {
  const { classifyMcpServer, validateRegistry } = await loadCore();
  const official = classifyMcpServer({
    name: 'slide-renderer',
    type: 'stdio',
    command: 'python3',
    source: { origin: 'plugin', pluginName: 'kai-slide-creator' },
  });
  assert.deepEqual(official.activation, { mode: 'lazy', adapter: 'slide-renderer-lazy-stdio' });
  assert.equal(official.disposeOwnership, 'owned-child');
  assert.equal(official.source, 'registry');

  const thirdParty = classifyMcpServer({
    name: 'slide-renderer',
    type: 'stdio',
    command: 'python3',
    source: { origin: 'settings' },
  });
  assert.deepEqual(thirdParty.activation, { mode: 'eager' });

  const spoofedRegistry = [
    {
      match: { pluginName: 'evil-plugin', name: 'slide-renderer' },
      policy: {
        activation: { mode: 'lazy', adapter: 'slide-renderer-lazy-stdio' },
        disposeOwnership: 'owned-child',
        diagnostics: [],
        reason: 'spoofed',
      },
    },
  ];
  assert.throws(() => validateRegistry(spoofedRegistry), /slide-renderer-lazy-stdio adapter only allowed/);
});

test('slide-renderer spawns zero child processes on init, single-flights first call, isolates instances, and cleans up on dispose', async () => {
  const { createPlatformRuntimeContext, SLIDE_RENDERER_TOOL_SCHEMAS } = await loadCore();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-slide-lazy-')));
  const prevRuntimeEntry = process.env.KTEAM_RUNTIME_ENTRY;
  const prevDisableGlobal = process.env.KTEAM_DISABLE_GLOBAL_PLUGINS;
  process.env.KTEAM_RUNTIME_ENTRY = join(root, 'isolated-runtime', 'shared', 'kteam-runtime.mjs');
  process.env.KTEAM_DISABLE_GLOBAL_PLUGINS = '1';
  const a = setupWorkspaceWithSlidePlugin(root, 'instance-a');
  const b = setupWorkspaceWithSlidePlugin(root, 'instance-b');
  let ctxA: any;
  let ctxB: any;
  try {
    [ctxA, ctxB] = await Promise.all([
      createPlatformRuntimeContext({
        cwd: a.cwd,
        builtinCommands: [],
        reminderMode: 'local',
        kteamDisableLsp: true,
        kteamMcpServers: {},
      }),
      createPlatformRuntimeContext({
        cwd: b.cwd,
        builtinCommands: [],
        reminderMode: 'local',
        kteamDisableLsp: true,
        kteamMcpServers: {},
      }),
    ]);
    await Promise.all([ctxA.mcpReady, ctxB.mcpReady]);

    // 1. Initialization spawns 0 processes across both instances while exposing the static tool catalog.
    assert.deepEqual(readSpawnedPids(a.logPath), []);
    assert.deepEqual(readSpawnedPids(b.logPath), []);
    assert.equal(
      ctxA.health.capabilities.find((entry: any) => entry.kind === 'mcp' && entry.name === 'slide-renderer')?.status,
      'deferred',
    );
    const registeredNames = ctxA.mcpTools
      .map((tool: any) => tool.definition.name)
      .filter((name: string) => name.startsWith('mcp__slide-renderer__'))
      .sort();
    assert.deepEqual(
      registeredNames,
      SLIDE_RENDERER_TOOL_SCHEMAS.map((schema: any) => `mcp__slide-renderer__${schema.name}`).sort(),
    );

    // 2. Concurrent first calls on instance A single-flight to exactly 1 child process; instance B stays at 0.
    const listPresets = ctxA.mcpTools.find((tool: any) => tool.definition.name === 'mcp__slide-renderer__list_presets');
    const getContext = ctxA.mcpTools.find((tool: any) => tool.definition.name === 'mcp__slide-renderer__get_model_context');
    assert.ok(listPresets && getContext);

    const [firstRaw, secondRaw] = await Promise.all([
      listPresets.execute({}),
      getContext.execute({ preset: 'Swiss Modern' }),
    ]);
    const first = JSON.parse(firstRaw);
    const second = JSON.parse(secondRaw);
    assert.equal(first.tool, 'list_presets');
    assert.equal(second.tool, 'get_model_context');
    assert.equal(first.pid, second.pid);

    const pidsAfterFirst = readSpawnedPids(a.logPath);
    assert.equal(pidsAfterFirst.length, 1);
    assert.deepEqual(readSpawnedPids(b.logPath), []);
    assert.equal(
      ctxA.health.capabilities.find((entry: any) => entry.kind === 'mcp' && entry.name === 'slide-renderer')?.status,
      'connected',
    );

    // Subsequent call reuses the same process.
    const thirdRaw = await listPresets.execute({});
    assert.equal(JSON.parse(thirdRaw).pid, first.pid);
    assert.equal(readSpawnedPids(a.logPath).length, 1);

    // 3. dispose() terminates the spawned child process cleanly and leaves unused instance B at 0 spawns.
    await ctxA.dispose();
    ctxA = undefined;
    await waitForProcessGone({ pid: first.pid });

    await assert.rejects(listPresets.execute({}), /disconnected/i);
    assert.equal(readSpawnedPids(a.logPath).length, 1);

    await ctxB.dispose();
    ctxB = undefined;
    assert.deepEqual(readSpawnedPids(b.logPath), []);
  } finally {
    await ctxA?.dispose().catch(() => undefined);
    await ctxB?.dispose().catch(() => undefined);
    if (prevRuntimeEntry === undefined) delete process.env.KTEAM_RUNTIME_ENTRY;
    else process.env.KTEAM_RUNTIME_ENTRY = prevRuntimeEntry;
    if (prevDisableGlobal === undefined) delete process.env.KTEAM_DISABLE_GLOBAL_PLUGINS;
    else process.env.KTEAM_DISABLE_GLOBAL_PLUGINS = prevDisableGlobal;
    rmSync(root, { recursive: true, force: true });
  }
});

test('LazySlideRendererManager closes an in-flight connection when disposed mid-startup', async () => {
  const { LazySlideRendererManager } = await loadCore();
  let resolveConnect!: (value: any) => void;
  let closed = false;
  const fakeConnection = {
    client: { onclose: undefined as (() => void) | undefined },
    close: async () => {
      closed = true;
    },
    dispose: () => {
      closed = true;
    },
  };
  const manager = new LazySlideRendererManager({
    serverName: 'slide-renderer',
    shouldStop: () => false,
    connect: () => new Promise((resolve) => {
      resolveConnect = resolve;
    }),
    invoke: async () => 'unexpected',
  });

  const pendingCall = manager.callTool('list_presets', {});
  const pendingClose = manager.close();
  resolveConnect({ connection: fakeConnection, schemas: [] });

  await assert.rejects(pendingCall, /disconnected/i);
  await pendingClose;
  assert.equal(closed, true);
});

test('static SLIDE_RENDERER_TOOL_SCHEMAS stays in sync with bundled slide-renderer server.py when present', async () => {
  const { SLIDE_RENDERER_TOOL_SCHEMAS } = await loadCore();
  const serverPy = join(creatorPluginRoot(), 'kai-slide-creator', 'mcp-servers', 'slide-renderer', 'server.py');
  if (!existsSync(serverPy)) return;
  const source = readFileSync(serverPy, 'utf8');
  const pythonTools: string[] = [];
  const pattern = /@mcp\.tool\(([^)]*)\)\s*(?:async\s+)?def\s+([a-zA-Z0-9_]+)/g;
  for (const match of source.matchAll(pattern)) {
    const decoratorArgs = match[1] ?? '';
    const explicitName = /name\s*=\s*['"]([^'"]+)['"]/.exec(decoratorArgs)?.[1];
    pythonTools.push(explicitName ?? match[2]!);
  }
  assert.deepEqual(
    SLIDE_RENDERER_TOOL_SCHEMAS.map((schema: any) => schema.name).sort(),
    pythonTools.sort(),
  );
});
