// Loaded only inside a disposable Pi evaluation. Keep actual tool execution
// behind the same copied-file boundary as the other native runners.
import { readFileSync, writeFileSync } from 'node:fs';
import { readTools } from './skill-evals-tools.mjs';

export default function evalTools(pi) {
  const { plugin, cwd, allowed, maxCalls } = JSON.parse(readFileSync('tools.json', 'utf8'));
  const tools = readTools(plugin, cwd, allowed, { skills: allowed.includes('Skill') });
  let calls = 0;
  for (const { name, description, inputSchema } of tools.definitions) {
    pi.registerTool({
      name, label: name, description, parameters: inputSchema,
      async execute(_id, args) {
        if (++calls > maxCalls) throw Error('Eval tool-call limit exceeded');
        return { content: [{ type: 'text', text: tools.call(name, args) }] };
      },
    });
  }
  pi.on('session_start', () => {
    writeFileSync('active.json', JSON.stringify(pi.getActiveTools()), { mode: 0o600 });
  });
}
