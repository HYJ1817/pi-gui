import { passesMaterialScreen } from './agent-material-screen.js';
import { assertPreviewRelative } from './file-preview-reader.js';

export class MaterialError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function requireFact(condition, code = 'invalid_selection') {
  if (!condition) throw new MaterialError(code);
}

const privateName = /^(?:\.env(?:[._-].*)?|\.ssh|\.aws|\.azure|\.gnupg|\.docker|\.kube|\.config|\.pi(?:-gui)?|\.codex|\.claude|\.npmrc|\.yarnrc(?:\.yml)?|\.pypirc|\.netrc|_netrc|\.git(?:config|-credentials|modules|attributes)?|\.husky|node_modules|\.?credentials?(?:[._-].*)?|\.?secrets?(?:[._-].*)?|\.?tokens?(?:[._-].*)?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|known_hosts|authorized_keys|\.bash_history|\.zsh_history|\.gitcookies|\.htpasswd|kubeconfig|\.pgpass)$/iu;
const privateSuffix = /(?:\.(?:pem|key|pfx|p12|jks|kdbx?|keystore|ppk|der|crt|cer|db|sqlite3?|log|env|tfstate|ovpn)|(?:^|[._-])(?:secrets?|credentials?|private[_-]?key|service[_-]?account)(?:[._-].*)?)$/iu;
const binarySuffix = /\.(?:exe|dll|so|dylib|wasm|bin|zip|7z|rar|tar|gz|pdf|png|jpe?g|gif|webp|ico|woff2?|ttf|mp[34]|mov|avi|docx?|xlsx?|pptx?)$/iu;

export function screen(text) {
  requireFact(passesMaterialScreen(text), 'secret');
}

export function safeName(name) {
  try { assertPreviewRelative(name); } catch { throw new MaterialError('unsafe_path'); }
  requireFact(name.length <= 320 && !name.includes('\\') && name === name.normalize('NFC')
    && !/[\u0080-\u009f\u202a-\u202e\u2066-\u2069\ufffd\ud800-\udfff]/u.test(name), 'unsafe_path');
  const parts = name.split('/');
  requireFact(parts.length <= 32, 'unsafe_path');
  for (const part of parts) {
    requireFact(part.trim() === part && !/~[0-9]+(?:\.|$)/.test(part)
      && !/^(?:conin\$|conout\$|(?:com|lpt)[¹²³])(?:\.|$)/iu.test(part), 'unsafe_path');
    requireFact(!privateName.test(part) && !privateSuffix.test(part)
      && !/^\.(?:env|npmrc|netrc|git-credentials|htpasswd)(?:\b|_)/i.test(part)
      && !/^(?:passwords?|\.?(?:bash|zsh|fish)_history|\.?(?:gcloud|kubernetes)|\.vault|\.saaspass)(?:[._-]|$)/i.test(part), 'sensitive_path');
  }
  requireFact(!binarySuffix.test(name), 'binary');
  screen(name);
  return name;
}
