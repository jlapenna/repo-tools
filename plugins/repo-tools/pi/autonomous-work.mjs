// Pi persists custom entries on the current branch. Keep grants distinct from
// pasted skill text, file inspection and extension-authored follow-ups.
import { evaluateConversation, isHookDisabled } from '../scripts/repo-autonomous-work-hook.mjs';

const grant = 'repo-tools:autonomous-work';
const continuation = 'repo-tools:continuation';
const text = content => typeof content === 'string' ? content :
  content.filter(part => part.type === 'text').map(part => part.text).join('\n');

function conversation(branch) {
  const events = [];
  for (const entry of branch) {
    if (entry.type === 'custom' && entry.customType === grant) {
      events.push({ kind: 'skill', name: 'autonomous-work' });
    } else if (entry.type === 'custom_message' && entry.customType === continuation) {
      events.push({ kind: 'continuation' });
    } else if (entry.type === 'message') {
      const { role, content } = entry.message;
      if (role === 'user') {
        const request = text(content).replace(/^<skill name="autonomous-work" [^>]+>[\s\S]*?\n<\/skill>\s*/, '');
        events.push({ kind: 'user', text: request });
      } else if (role === 'assistant') {
        events.push({ kind: 'assistant', text: text(content) });
      } else if (role === 'toolResult') {
        events.push({ kind: 'activity' });
      }
    }
  }
  return events;
}

export default function autonomousWork(pi) {
  let requested = false;
  pi.on('input', event => {
    requested = event.source !== 'extension' && /^\/skill:autonomous-work(?:\s|$)/.test(event.text);
  });
  pi.on('before_agent_start', event => {
    const invoked = requested;
    requested = false;
    if (invoked && !isHookDisabled() && event.prompt?.startsWith('<skill name="autonomous-work" location="')) {
      pi.appendEntry(grant, {});
    }
  });
  pi.on('agent_before_settle', (event, ctx) => {
    if (isHookDisabled() || event.continue || ctx.hasPendingMessages()) return;
    const branch = ctx.sessionManager.getBranch();
    const last = branch.findLast(entry => entry.type === 'message')?.message;
    if (last?.role !== 'assistant' || last.stopReason !== 'stop') return;
    const decision = evaluateConversation({ harness: 'pi', events: conversation(branch) });
    if (!decision.shouldContinue) return;
    return {
      entries: [...event.entries, {
        type: 'custom_message', customType: continuation, content: decision.message, display: true,
      }],
      continue: true,
    };
  });
}
