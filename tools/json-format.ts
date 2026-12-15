/**
 * Human-friendly JSON for aircraft data files: objects are indented, short numeric arrays stay on one line,
 * table `data` arrays are broken into one line per first-dimension slice.
 */
type J = null | boolean | number | string | J[] | { [k: string]: J };

const isNumArray = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === 'number');
const isShort = (v: J) => JSON.stringify(v).length <= 110;

function fmt(v: J, ind: string, key: string | null, parent: { [k: string]: J } | null): string {
  const next = ind + '  ';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    if (key === 'data' && isNumArray(v) && parent && Array.isArray(parent.bp)) {
      const bp = parent.bp as number[][];
      const chunk = bp.slice(1).reduce((a, b) => a * b.length, 1);
      if (chunk > 1 && v.length > chunk) {
        const lines: string[] = [];
        for (let i = 0; i < v.length; i += chunk) lines.push(next + v.slice(i, i + chunk).join(', '));
        return '[\n' + lines.join(',\n') + '\n' + ind + ']';
      }
      return '[' + v.join(', ') + ']';
    }
    if (isNumArray(v)) return '[' + v.join(', ') + ']';
    if (v.every((x) => Array.isArray(x) && isNumArray(x)) && key === 'bp') {
      return '[\n' + (v as number[][]).map((r) => next + '[' + r.join(', ') + ']').join(',\n') + '\n' + ind + ']';
    }
    if (isShort(v)) return '[' + v.map((x) => fmt(x, next, null, null)).join(', ') + ']';
    return '[\n' + v.map((x) => next + fmt(x, next, null, null)).join(',\n') + '\n' + ind + ']';
  }
  const entries = Object.entries(v).filter(([, x]) => x !== undefined);
  if (entries.length === 0) return '{}';
  if (isShort(v) && !entries.some(([, x]) => typeof x === 'object' && x !== null && !Array.isArray(x) && Object.keys(x).length > 3))
    return '{ ' + entries.map(([k, x]) => JSON.stringify(k) + ': ' + fmt(x as J, next, k, v)).join(', ') + ' }';
  return '{\n' + entries.map(([k, x]) => next + JSON.stringify(k) + ': ' + fmt(x as J, next, k, v)).join(',\n') + '\n' + ind + '}';
}

export function formatAircraftJson(obj: unknown): string {
  return fmt(JSON.parse(JSON.stringify(obj)) as J, '', null, null) + '\n';
}
