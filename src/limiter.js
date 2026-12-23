const MAX_KEYS = 10_000;

// IPv6は1契約に/64が割り当てられるため、アドレス単位では制限を回避できてしまう
export function limitKey(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail = []] = ip.split('::').map((part) => (part ? part.split(':') : []));
  const zeros = Array(Math.max(0, 8 - head.length - tail.length)).fill('0');
  return [...head, ...zeros, ...tail].slice(0, 4).join(':');
}

export function createLimiter({ max, windowMs, now }) {
  const entries = new Map();

  function current(key) {
    const entry = entries.get(key);
    return entry && entry.resetAt > now() ? entry : null;
  }

  return {
    isBlocked: (key) => (current(key)?.count ?? 0) >= max,
    hit(key) {
      const entry = current(key);
      entries.delete(key);
      if (entries.size >= MAX_KEYS) entries.delete(entries.keys().next().value);
      entries.set(key, { count: (entry?.count ?? 0) + 1, resetAt: entry?.resetAt ?? now() + windowMs });
    },
    clear: (key) => entries.delete(key),
  };
}
