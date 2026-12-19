import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { execFile } from '../../../../src/runtime/harness-child-process.js';
import { classifyCuaRuntimeFailure } from '../mcp/cua-runtime-failure.js';
import type { CuaConnection } from '../mcp/cua-connection-manager.js';
import { normalizeMcpRuntimeToolResult } from '../../ai/mcp/runtime/client.js';

const driver = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
const requirement = 'identifier "com.trycua.driver" and anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7"';
const secret = randomBytes(32);
const renewed = new Map<string, string>();
const inputs = new Set(['click', 'double_click', 'right_click', 'scroll', 'press_key', 'type_text', 'set_value']);
const identity = () => {
  const info = statSync(driver, { bigint: true });
  if (!info.isFile() || realpathSync(driver) !== driver) throw Error('computer_driver_changed');
  return [info.dev, info.ino, info.size, info.ctimeNs].join(':');
};
const daemon = (value: unknown) => {
  const source = (value as { source?: Record<string, unknown> })?.source;
  if (source?.bundle_id !== 'com.trycua.driver' || source.executable !== driver || source.disclaim_env !== false ||
      source.attribution !== 'driver-daemon' || typeof source.pid !== 'number' || !Number.isSafeInteger(source.pid) ||
      source.pid < 1 || source.responsible_pid !== source.pid) throw Error('computer_driver_identity_unverified');
  const report = value as Record<string, unknown>;
  if (report.accessibility !== true || report.screen_recording !== true) {
    throw Error('Permission required: 请检查电脑控制的辅助功能和屏幕录制权限。');
  }
  return source.pid;
};

// No shell or model data in argv. Callers supply only translated native operations.
function invoke(command: string, args: string[], data: unknown, signal: AbortSignal | undefined, timeout: number) {
  signal?.throwIfAborted();
  return new Promise<{ ok: boolean; text: string }>((resolve, reject) => {
    const stop = () => { child.kill('SIGTERM'); };
    const child = execFile(command, args, { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 },
      (error: Error | null, text: string) => {
        signal?.removeEventListener('abort', stop);
        if (signal?.aborted) reject(signal.reason);
        else if (error && !text) reject(Error('computer_driver_call_failed'));
        else resolve({ ok: !error, text });
      });
    signal?.addEventListener('abort', stop, { once: true });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(data));
  });
}

/** MCP stdio snapshots belong to one connection. Only the signed driver's
 * own daemon transport supports a named observation across approval pauses.
 * This adapter sits below the native ABI, never retries or remaps input. */
export function taskWindowConnection(connection: CuaConnection, config: { type: string; command?: string; args?: string[] },
  task: string | undefined, timeout: number, assertCurrent?: () => Promise<void>, structuredTree = false): CuaConnection {
  if (process.platform !== 'darwin' || !task || config.type !== 'stdio' || config.args?.length !== 1 ||
      config.args[0] !== 'mcp' || !config.command || !isAbsolute(config.command) || realpathSync(config.command) !== driver) return connection;
  return {
    dispose: () => connection.dispose(),
    async callToolResult(name, input, options) {
      if (name !== 'get_window_state' && !(inputs.has(name) && typeof input.element_token === 'string')) {
        return connection.callToolResult(name, input, options);
      }
      // A grant for another window, even in the same job, cannot address this snapshot.
      const { pid: targetPid, window_id: windowId } = input;
      if (typeof targetPid !== 'number' || !Number.isSafeInteger(targetPid) || targetPid <= 0 ||
          typeof windowId !== 'number' || !Number.isSafeInteger(windowId) || windowId <= 0) {
        return connection.callToolResult(name, input, options);
      }
      const signal = options?.signal;
      const verified = identity();
      const signature = await invoke('/usr/bin/codesign', ['--verify', '--strict', '-R=' + requirement, driver], {}, signal, 5000);
      if (!signature.ok || identity() !== verified) throw Error('computer_driver_changed');
      const mcp = await connection.callToolResult('check_permissions', {}, options);
      if (mcp.isError) throw Error('computer_driver_identity_unverified');
      const pid = daemon(mcp.structuredContent);
      const cli = await invoke(driver, ['call', 'check_permissions'], {}, signal, 5000);
      if (!cli.ok || daemon(JSON.parse(cli.text)) !== pid) throw Error('computer_driver_identity_unverified');
      const initial = 'kt-' + createHmac('sha256', secret).update(JSON.stringify([task, verified, pid, targetPid, windowId])).digest('hex').slice(0, 28);
      const session = renewed.get(initial) ?? initial;
      await assertCurrent?.();
      if (identity() !== verified) throw Error('computer_driver_changed');
      // Only the signed daemon route has a durable, window-bound snapshot.
      // Keep the same rendering for existing clients and include structured
      // rows for stable element references and optional post-action checks.
      const capture = structuredTree && name === 'get_window_state' ? { tree_format: 'both', max_elements: 2000 } : {};
      const result = await invoke(driver, ['call', name], { ...capture, ...input, session }, signal, timeout);
      let response;
      try { response = JSON.parse(result.text); } catch { throw Error('computer_driver_result_unverified'); }
      if (!response || typeof response !== 'object' || Array.isArray(response)) throw Error('computer_driver_result_unverified');
      if (result.ok && name === 'get_window_state' && (response.pid !== targetPid || String(response.window_id) !== String(windowId))) {
        throw Error('computer_driver_window_changed');
      }
      // The daemon's structured CLI representation embeds its image. Keep
      // it out of history and permission traces just as the MCP wrapper does.
      const content: Record<string, unknown>[] = [];
      for (const field of Object.keys(response)) {
        if (!/^screenshot_\w+_b64$/.test(field)) continue;
        content.push({ type: 'image', mimeType: response.screenshot_mime_type, data: response[field] });
        delete response[field];
      }
      const text = !result.ok ? response.hint ?? response.code ?? 'computer_driver_call_failed'
        : response.snapshot_id ? `pid=${response.pid} window_id=${response.window_id} snapshot_id=${response.snapshot_id}\nelement_token for row [N] = ${response.snapshot_id}:N\n${response.tree_markdown ?? ''}`
        : JSON.stringify(response);
      const receipt = normalizeMcpRuntimeToolResult({ isError: !result.ok, content: [{ type: 'text', text }, ...content], structuredContent: response });
      if (classifyCuaRuntimeFailure(receipt)?.kind === 'session_ended') {
        // A new observation must originate from this transport. Reopening the
        // unrelated default MCP session would not restore the named window.
        if ((renewed.get(initial) ?? initial) === session) {
          renewed.set(initial, 'kt-' + randomBytes(14).toString('hex'));
          if (renewed.size > 128) renewed.delete(renewed.keys().next().value!);
        }
        throw Error('窗口会话已过期，请用 capture 重新观察目标窗口，核对结果后再决定是否继续。');
      }
      return receipt;
    },
  };
}
