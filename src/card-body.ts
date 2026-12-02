export const fallbackOptions = ['Approve', 'Hold'];

export function splitAsk(ask: string) {
  const lines = ask.trimEnd().split(/\r?\n/);
  const options: string[] = [];
  const optionLine = /^[ \t]+-[ \t]+(\S.*)$/;
  let match = lines.at(-1)?.match(optionLine);
  while (match) {
    options.unshift(match[1].trim());
    lines.pop();
    match = lines.at(-1)?.match(optionLine);
  }
  return { question: lines.pop()?.trim() ?? '', context: lines.join('\n').trim(), options };
}

export function renderCardBody(ask: string, structured?: { prompt: string; context?: string }, why = '', links: string[] = []) {
  const rendered = structured ? undefined : splitAsk(ask);
  const question = structured?.prompt.trim() ?? rendered?.question ?? '';
  const context = structured?.context?.trim() ?? rendered?.context ?? '';
  const description = [context, why.trim()]
    .filter(value => value && value !== question && value !== 'A decision is pending in Orca.');
  return {
    question,
    description: [...new Set(description), ...links.map(url => `<${url}>`)].join('\n\n'),
  };
}
