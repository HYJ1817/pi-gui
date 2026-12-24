/* 项目设置的模型候选项来源。Runtime 不读 Classic 桥的 S.models。 */

const list = value => Array.isArray(value) ? value : [];

export function settingsModelCatalog({ kind, live, fetched, classic } = {}) {
  if (kind === 'runtime') {
    const ready = list(live);
    if (ready.length) return ready;
    return list(fetched);
  }
  return list(classic);
}
