/**
 * 兄弟の見出し。同じ苗字なら「船山梓・渓太」のように苗字は1回だけ横に並べる。
 */
export function formatSiblingHeading(names: string[]): string {
  const parts = names
    .map((name) => splitName_(String(name || '')))
    .filter((part) => part.family);
  if (!parts.length) return '';

  const family = parts[0].family;
  const sameFamily = parts.every((part) => part.family === family && part.given);
  if (sameFamily) {
    return family + parts.map((part) => part.given).join('・');
  }

  return parts.map((part) => part.family + part.given).join('・');
}

function splitName_(name: string): { family: string; given: string } {
  const normalized = name.replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
  const space = normalized.indexOf(' ');
  if (space < 0) return { family: normalized, given: '' };
  return {
    family: normalized.slice(0, space),
    given: normalized.slice(space + 1).replace(/ /g, '')
  };
}
