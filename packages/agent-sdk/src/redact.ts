const MASK = '[скрыто]';

const CREDENTIAL_PATTERNS: RegExp[] = [
  /(Bearer\s+)[\w.~+/=-]{6,}/gi,
  /([?&](?:api[_-]?key|access[_-]?token|token|secret|password|auth|key)=)[^&#\s"']+/gi,
];

/**
 * Создаёт функцию маскирования значений секретов, объявленных в `manifest.secrets`,
 * а также типовых токенов в URL и заголовках ошибок/логов.
 */
export function createSecretRedactor(
  secretKeys: Iterable<string>,
  env: NodeJS.ProcessEnv = process.env,
): (text: string) => string {
  const keys = [...new Set(secretKeys)];

  return (input: string): string => {
    if (!input) return input;
    const candidates = new Set<string>();
    for (const key of keys) {
      const raw = env[key];
      if (!raw || raw.length < 4) continue;
      candidates.add(raw);
      const encoded = encodeURIComponent(raw);
      if (encoded.length >= 4) candidates.add(encoded);
      if (raw.length >= 6) {
        candidates.add(Buffer.from(raw, 'utf8').toString('base64'));
      }
    }

    let out = input;
    const sorted = [...candidates].sort((a, b) => b.length - a.length);
    for (const secret of sorted) {
      out = out.split(secret).join(MASK);
    }
    for (const pattern of CREDENTIAL_PATTERNS) {
      out = out.replace(pattern, `$1${MASK}`);
    }
    return out;
  };
}
