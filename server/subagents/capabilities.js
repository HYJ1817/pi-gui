/* Read-only qualification of the exact Pi package selected by pi-launch.
 * Source qualification is not a live Pi/model test. Unknown contracts stay shut.
 * These four reviewed method bodies are from Pi 1.7.0's distributed public
 * source; version numbers alone never grant this capability. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const MAX_SOURCE_BYTES = 512 * 1024;
const sha = text => createHash('sha256').update(text).digest('hex');
const CONTRACTS = Object.freeze({
  rpcModel: '95994e2628c6146518f156ff14daaf956359e92b082556ea3b598540b59919ae',
  rpcThinking: '483f34dfa31db6b545a106c0b8ff3b2bbe1136964460f90bfb42ed650d3fe58a',
  model: '0bac97f847fec9b31222f0e1a1025bef57b22c268ff7e6cf78146a85f08e6316',
  thinking: 'dcf7cf45a70b2fe0ff66e62f5b1853991c330d37d5e528fdf5a9c98d7445691d',
});
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

function readSource(root, relative) {
  const parts = relative.split('/');
  let file = root;
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { bigint: true });
    if (stat.isSymbolicLink() || (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) throw Error('source_unproven');
  }
  const before = fs.lstatSync(file, { bigint: true });
  if (before.size > BigInt(MAX_SOURCE_BYTES)) throw Error('source_oversized');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!sameFile(before, opened)) throw Error('source_replaced');
    const bytes = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw Error('source_truncated');
      offset += count;
    }
    const text = bytes.toString('utf8');
    if (!Buffer.from(text).equals(bytes) || !sameFile(opened, fs.fstatSync(fd, { bigint: true }))
      || !sameFile(opened, fs.lstatSync(file, { bigint: true })) || fs.realpathSync(file) !== file) throw Error('source_replaced');
    return { text, digest: sha(bytes) };
  } finally { fs.closeSync(fd); }
}

export function probeSubagentModelSelection(packageDir) {
  try {
    if (typeof packageDir !== 'string' || !path.isAbsolute(packageDir)) return { supported: null, code: 'model_contract_unavailable' };
    const root = path.resolve(packageDir), rootBefore = fs.lstatSync(root, { bigint: true });
    if (!rootBefore.isDirectory() || rootBefore.isSymbolicLink() || fs.realpathSync(root) !== root) throw Error('source_unproven');
    const rpc = readSource(root, 'dist/modes/rpc/rpc-mode.js');
    const agent = readSource(root, 'dist/core/agent-session.js');
    const bodies = {
      rpcModel: rpc.text.match(/^            case "set_model": \{[\s\S]*?^            \}/m)?.[0],
      rpcThinking: rpc.text.match(/^            case "set_thinking_level": \{[\s\S]*?^            \}/m)?.[0],
      model: agent.text.match(/^    async setModel\(model, options = \{\}\) \{[\s\S]*?^    \}/m)?.[0],
      thinking: agent.text.match(/^    setThinkingLevel\(level, options = \{\}\) \{[\s\S]*?^    \}/m)?.[0],
    };
    if (Object.entries(bodies).some(([key, body]) => !body || sha(body.replace(/\s+/g, ' ').trim()) !== CONTRACTS[key])) {
      return { supported: null, code: 'model_contract_unrecognized' };
    }
    const after = fs.lstatSync(root, { bigint: true });
    if (rootBefore.dev !== after.dev || rootBefore.ino !== after.ino || fs.realpathSync(root) !== root) throw Error('source_replaced');
    return { supported: true, stamp: sha(JSON.stringify([root, rpc.digest, agent.digest])) };
  } catch {
    return { supported: null, code: 'model_contract_unavailable' };
  }
}
