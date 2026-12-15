/* `/api/environment*` 的 HTTP 适配层。
 *
 * 业务在 environment-setup / environment-install；这里只做方法、JSON 形状与
 * 状态码映射。所有 /api/* 在 router 里已经先过 Origin + 令牌鉴权；本模块
 * 不接受路径、URL、命令或参数数组 —— 只接受固定的组件 id 与 `planId`。
 */
import { json, readBody, parseJsonObject, sendRequestError } from './http-utils.js';

const MAX_BODY = 16 * 1024;

async function readJson(req) {
  const text = await readBody(req, MAX_BODY);
  return parseJsonObject(text);
}

function methodNotAllowed(res) {
  return json(res, 405, { ok: false, code: 'method-not-allowed', error: 'Method not allowed' });
}

/**
 * @param setup       `createEnvironmentSetup()`
 * @param install     `createEnvironmentInstall()`
 * @param pathBusyReason  写入前同步核对当前 Pi 是否仍被占用
 * @param onPiPathChanged  Pi 路径改变后清 identity 缓存（server.js 注入）
 */
export function createEnvironmentRoutes({ setup, install = null, desktop = false, pathBusyReason = null, onPiPathChanged = null, onReady = null, now = () => new Date() } = {}) {
  if (!setup) throw new Error('environment routes require setup');

  async function report(res, force = false) {
    try {
      const environment = await setup.check({ force });
      if (setup.isCurrent && !setup.isCurrent(environment)) {
        return json(res, 409, { ok: false, code: 'environment-changed', error: '环境已变化，请重新检查。' });
      }
      if (force && environment.requiredReady) onReady?.();
      return json(res, 200, { ok: true, environment });
    } catch {
      return json(res, 500, { ok: false, code: 'detection-failed', error: '环境检测没有完成，请重试。' });
    }
  }

  async function setPiPath(value) {
    if (setup.effectivePiBinSource?.() === 'env') {
      return { status: 409, ok: false, code: 'env-locked', error: '已通过环境变量 PI_BIN 指定 Pi，向导不会覆盖它。' };
    }
    if (install?.busy?.()) return { status: 409, ok: false, code: 'busy', error: '请等待当前安装结束。' };
    try {
      const busy = pathBusyReason?.();
      if (busy) return { status: 409, ok: false, code: busy.code, error: busy.error };
    } catch {
      return { status: 409, ok: false, code: 'busy-unknown', error: '无法确认 Pi 是否空闲，请稍后重试。' };
    }
    const result = setup.setPiBinOverride(value);
    if (!result.ok) return { status: 400, ok: false, code: result.code || 'bad-path', error: result.error || 'Pi 路径不合法。' };
    try { onPiPathChanged?.(); } catch { /* 下一次检测会重新解析 */ }
    try {
      return { status: 200, ok: true, environment: await setup.check({ force: true }) };
    } catch {
      return { status: 500, ok: false, code: 'detection-failed', error: '环境检测没有完成，请重试。' };
    }
  }

  async function handle(req, res, url) {
    const path = url.pathname;
    if (path === '/api/environment') {
      if (req.method !== 'GET') return methodNotAllowed(res);
      return report(res, url.searchParams.get('recheck') === '1');
    }

    if (path === '/api/environment/recheck') {
      if (req.method !== 'POST') return methodNotAllowed(res);
      return report(res, true);
    }

    if (path === '/api/environment/install') {
      if (req.method !== 'POST') return methodNotAllowed(res);
      if (desktop) return json(res, 403, { ok: false, code: 'native-confirmation-required', error: '请在 Pi GUI 的原生确认窗口中确认安装。' });
      if (!install) return json(res, 503, { ok: false, code: 'not-wired', error: '环境安装模块未装配。' });
      let body;
      try {
        body = await readJson(req);
      } catch (error) {
        if (sendRequestError(res, error)) return;
        return json(res, 400, { ok: false, code: 'bad-json', error: '请求不是合法 JSON。' });
      }
      let result;
      try {
        result = await install.start({
          planId: typeof body.planId === 'string' ? body.planId : null,
          components: Array.isArray(body.components) ? body.components : null,
          consent: body.consent === true,
        });
      } catch {
        return json(res, 500, { ok: false, code: 'install-start-failed', error: '安装任务没有启动，请重试。' });
      }
      const payload = { ok: result.ok, job: result.job || null };
      if (!result.ok) {
        payload.code = result.code;
        payload.error = result.error;
      }
      if (result.report) payload.environment = result.report;
      return json(res, result.status || (result.ok ? 202 : 400), payload);
    }

    if (path === '/api/environment/job') {
      if (req.method !== 'GET') return methodNotAllowed(res);
      if (!install) return json(res, 503, { ok: false, code: 'not-wired', error: '环境安装模块未装配。' });
      const id = url.searchParams.get('id');
      const job = install.getJob(id || null);
      if (!job) return json(res, 404, { ok: false, code: 'not-found', error: '安装任务不存在。' });
      return json(res, 200, { ok: true, job });
    }

    if (path === '/api/environment/cancel') {
      if (req.method !== 'POST') return methodNotAllowed(res);
      if (!install) return json(res, 503, { ok: false, code: 'not-wired', error: '环境安装模块未装配。' });
      let body;
      try {
        body = await readJson(req);
      } catch (error) {
        if (sendRequestError(res, error)) return;
        return json(res, 400, { ok: false, code: 'bad-json', error: '请求不是合法 JSON。' });
      }
      const result = install.cancel(typeof body.id === 'string' ? body.id : null);
      return json(res, result.status || (result.ok ? 200 : 404), {
        ok: result.ok, code: result.code, error: result.error, job: result.job || null,
      });
    }

    if (path === '/api/environment/pi-path') {
      if (req.method !== 'POST') return methodNotAllowed(res);
      if (desktop) return json(res, 403, { ok: false, code: 'native-selection-required', error: '请通过原生文件选择窗口指定 Pi。' });
      let body;
      try {
        body = await readJson(req);
      } catch (error) {
        if (sendRequestError(res, error)) return;
        return json(res, 400, { ok: false, code: 'bad-json', error: '请求不是合法 JSON。' });
      }
      const value = body.path === null || body.path === '' ? null : body.path;
      const { status, ...result } = await setPiPath(value);
      return json(res, status, result);
    }

    if (path === '/api/environment/ack') {
      if (req.method !== 'POST') return methodNotAllowed(res);
      let body;
      try {
        body = await readJson(req);
      } catch (error) {
        if (sendRequestError(res, error)) return;
        return json(res, 400, { ok: false, code: 'bad-json', error: '请求不是合法 JSON。' });
      }
      let current;
      try {
        current = await setup.check({ force: false });
      } catch {
        return json(res, 500, { ok: false, code: 'detection-failed', error: '环境检测没有完成，请重试。' });
      }
      const completed = body.completed === true;
      const skippedOptional = body.skippedOptional === true;
      if (setup.isCurrent && !setup.isCurrent(current)) {
        return json(res, 409, { ok: false, code: 'environment-changed', error: '环境已变化，请重新检查。' });
      }
      if (Object.hasOwn(body, 'deferKey')) {
        if (completed || skippedOptional || typeof body.deferKey !== 'string' || !/^[a-f0-9]{64}$/.test(body.deferKey)) {
          return json(res, 400, { ok: false, code: 'invalid-ack', error: '推迟设置的请求无效。' });
        }
        if (current.requiredReady || current.install?.busy || install?.busy?.() || body.deferKey !== current.setup?.deferKey) {
          return json(res, 409, { ok: false, code: 'environment-changed', error: '环境已变化，请重新检查。' });
        }
        if (!setup.recordSetup({ deferredKey: current.setup.deferKey })) {
          return json(res, 500, { ok: false, code: 'save-failed', error: '未能保存推迟设置的选择。' });
        }
        return json(res, 200, { ok: true });
      }
      if (!completed && !skippedOptional) {
        return json(res, 400, { ok: false, code: 'invalid-ack', error: '没有需要记录的向导状态。' });
      }
      if (!current.requiredReady) {
        return json(res, 409, { ok: false, code: 'not-ready', error: '必需依赖尚未就绪，不能完成向导。', environment: current });
      }
      const stamp = now().toISOString();
      const saved = setup.recordSetup({
        completedAt: current.setup?.completedAt || stamp,
        lastRequiredReady: current.requiredReady,
        skippedOptionalAt: skippedOptional ? stamp : undefined,
      });
      if (!saved) return json(res, 500, { ok: false, code: 'save-failed', error: '未能保存向导状态。' });
      return report(res, true);
    }

    return json(res, 404, { ok: false, code: 'not-found', error: 'Not found' });
  }

  return { handle, setPiPath };
}
