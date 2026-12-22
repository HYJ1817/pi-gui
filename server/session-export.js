/* Session HTML is created outside the workspace, downloaded, then removed. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { json } from './http-utils.js';

export function createSessionExport({ rpc, runtime, resolvePackageDir, resolveConversation = null }) {
  async function supportsOutputPath() {
    try {
      const dir = resolvePackageDir();
      if (!dir) return false;
      const file = path.join(dir, 'dist', 'modes', 'rpc', 'rpc-types.d.ts');
      if ((await fs.stat(file)).size > 512 * 1024) return false;
      const text = await fs.readFile(file, 'utf8');
      return /type:\s*["']export_html["']\s*;\s*outputPath\?\s*:\s*string/.test(text);
    } catch { return false; }
  }

  async function handle(req, res) {
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });
    const ownerHeader = req.headers['x-pi-gui-runtime-owner'];
    let context;
    if (ownerHeader !== undefined) {
      try { context = await resolveConversation?.(JSON.parse(ownerHeader)); }
      catch { /* A stale or invalid owner cannot export via the Classic bridge. */ }
      if (!context) return json(res, 409, { ok: false, error: '会话已变化，请重试。' });
    } else {
      const cwd = runtime.getCurrentCwd(), run = rpc.getState().bridgeRun;
      const sameBridge = () => runtime.getCurrentCwd() === cwd && rpc.getState().bridgeRun === run;
      const readState = () => rpc.request({ type: 'get_state', __bridgeRun: run }, { timeoutMs: 30_000 });
      let session;
      context = { cwd, prepare: async () => {
        const state = await readState();
        if (!sameBridge()) throw new Error('stale');
        if (!state || state.__error) throw new Error('state-unconfirmed');
        if (state.messageCount === 0 || !state.sessionFile) throw Object.assign(new Error('empty_session'), { code: 'empty_session' });
        if (typeof state.sessionId !== 'string' || !state.sessionId || typeof state.sessionFile !== 'string') throw new Error('state-unconfirmed');
        session = { id: state.sessionId, file: state.sessionFile };
      }, current: async () => {
        if (!sameBridge()) return false;
        const state = await readState();
        if (!sameBridge()) return false;
        if (!state || Object.hasOwn(state, '__error') || typeof state.sessionId !== 'string' || typeof state.sessionFile !== 'string') {
          throw new Error('state-unconfirmed');
        }
        return state.sessionId === session.id && state.sessionFile === session.file;
      },
        request: outputPath => rpc.request({ type: 'export_html', outputPath, __bridgeRun: run }, { timeoutMs: 30_000 }) };
    }
    const { cwd } = context;
    if (!cwd) return json(res, 409, { ok: false, error: '请先选择项目' });
    const relativeTemp = path.relative(cwd, os.tmpdir());
    if (!relativeTemp || (!relativeTemp.startsWith('..' + path.sep) && relativeTemp !== '..' && !path.isAbsolute(relativeTemp))) {
      return json(res, 409, { ok: false, error: '系统临时目录位于当前项目内，无法安全导出。请选择项目外的工作目录。' });
    }
    if (!await supportsOutputPath()) return json(res, 409, { ok: false, error: '当前 Pi 未确认支持项目外导出（outputPath），请使用支持此能力的 Pi。' });
    let dir;
    try {
      await context.prepare?.();
      // Never accept an output path from the Web renderer.
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-gui-export-'));
      const outputPath = path.join(dir, 'session.html');
      if (!await context.current()) throw new Error('stale');
      const result = await context.request(outputPath);
      if (!await context.current()) throw new Error('stale');
      if (['No session to export', 'Nothing to export yet - start a conversation first', 'Cannot export in-memory session to HTML'].includes(result?.__error)) {
        throw Object.assign(new Error('empty_session'), { code: 'empty_session' });
      }
      if (!result || result.__error || typeof result.path !== 'string' || path.resolve(result.path) !== outputPath) throw new Error('export-failed');
      const stat = await fs.lstat(outputPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024) throw new Error('invalid-file');
      const html = await fs.readFile(outputPath);
      if (html.length > 32 * 1024 * 1024 || !await context.current()) throw new Error('stale');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'attachment; filename="pi-session.html"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': html.length,
      });
      res.end(html);
    } catch (error) {
      if (error?.code === 'empty_session') return json(res, 409, { ok: false, error: '请先发送一条消息，再导出会话。' });
      return json(res, 502, { ok: false, error: error?.message === 'stale'
        ? '会话已变化，请重新选择后再导出。' : '会话导出失败，请稍后重试。' });
    } finally {
      if (dir) {
        try { await fs.rm(dir, { recursive: true, force: true }); }
        catch {
          // The response may already be sent. Do not terminate the server or log session paths.
          console.warn('会话导出临时文件清理失败，请检查系统临时目录权限。');
        }
      }
    }
  }
  return { handle };
}
