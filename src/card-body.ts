const approve = /^[ \t]*[•*-][ \t]+Approve[ \t]*$/i;
const hold = /^[ \t]*[•*-][ \t]+Hold[ \t]*$/i;

export function renderCardBody(item: string, ask: string, why: string, itemUrl: string, links: string[]) {
  const lines = ask.trimEnd().split(/\r?\n/);
  const [first = '', second = ''] = lines.slice(-2);
  // Orca appends the choices to its question text. Only strip the trailing pair.
  if ((approve.test(first) && hold.test(second)) || (hold.test(first) && approve.test(second))) {
    lines.splice(-2);
  }

  const question = lines.join('\n').trim();
  const references = [itemUrl ? `<${itemUrl}>` : `Open item #${item} in Orca`, ...links.map(url => `<${url}>`)];
  return [question, `**Why:** ${why.trim()}`, references.join('\n')].filter(Boolean).join('\n\n');
}
