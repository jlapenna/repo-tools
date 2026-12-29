#!/usr/bin/env node
// Lifecycle Stop / idle hook for sessions granted autonomy via the
// autonomous-work skill. Supports Claude Code, Codex, OpenCode, Pi, and
// Antigravity from one shared, dependency-free ESM implementation.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOOK_MARKER = '[autonomous-work-hook]';
// Continuations are unlimited while the agent makes progress. This many
// consecutive stalled turns with no tool activity at all (empty turns, API
// errors, a false-positive stall repeated verbatim) stop the loop.
export const MAX_IDLE_CONTINUATIONS = 3;

const SKILL_PATH_RE = /(?:^|[\s"'`(=:/\\])autonomous-work[\\/](?:SKILL\.md|references[\\/][^\s"'`):]+\.md)(?=$|[\s"'`):])/i;
const SKILL_WRITE_TOOL_RE = /^(?:write|edit|multiedit|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|apply_patch|notebookedit|notebook_edit)$/i;
const SKILL_WRITE_CMD_RE = /\b(?:git\s+(?:add|diff|checkout|rm|mv)|rm|mv|cp|tee|sed\s+-i|perl\s+-[a-z]*i)\b/i;
const SLASH_OR_DOLLAR_SKILL_RE = /(?:<command-name>\s*\/(?:repo-tools:)?autonomous-work\s*<\/command-name>|@\[\/?(?:repo-tools:)?autonomous-work\]|(?:^|[\s"'`([<])[/$](?:repo-tools:)?autonomous-work(?=$|[\s"'`,.:;!?)>\]]))/i;
const CODEX_SKILL_BLOCK_RE = /<skill>\s*<name>(?:repo-tools:)?autonomous-work<\/name>/i;
const AGY_SKILL_INVOCATION_RE = /<SKILL>\s*The user has explicitly invoked the \((?:repo-tools:)?autonomous-work\) skill\./i;
const OPENCODE_SKILL_CONTENT_RE = /<skill_content\b[^>]*\bname=["']?(?:repo-tools:)?autonomous-work["']?/i;
const SYNTHETIC_PLUGIN_BLOCK_RE = /<(?:hindsight_pages|hindsight_page_refresh)>[\s\S]*?<\/(?:hindsight_pages|hindsight_page_refresh)>/gi;
const SKILL_BODY_SIGNATURE_RE = /^#\s+Autonomous work\b[\s\S]{0,400}\bCarry the requested task as far as its existing authorization allows\./m;
// Plain-words autonomy requests. These never grant autonomy to the Stop hook;
// only loading autonomous-work does. The UserPromptSubmit hook uses this to
// tell the agent to load the skill, so activation stays explicit.
const PROSE_AUTONOMY_GRANT_RE = new RegExp(
  // The phrase must open a sentence as an instruction, so quoted skill text,
  // pasted logs and test names that merely contain the words do not count.
  // Quoted spans, code and blockquotes are removed before this runs (see
  // withoutQuotedText), and a sentence that ends in a question is not a grant.
  String.raw`(?:^|[.!?;,]\s+|\n\s*)(?:(?:please|now|ok(?:ay)?|so|then|and),?\s+)*(?:i\s+want\s+you\s+to\s+|you\s+should\s+)?` +
    '(?:' +
    [
      String.raw`keep\s+(?:going|working|at\s+it)\b`,
      // The gap cannot cross clause punctuation or a negation, so "work with
      // me, not autonomously" and "don't work autonomously" are not grants.
      String.raw`(?:continue|work|proceed|carry\s+on|finish|resume)\b(?:(?!\b(?:not|no|never|without|don't|dont|doesn't|do\s+not)\b)[^.\n,;!?]){0,40}\bautonomously\b`,
      String.raw`(?:do\s+not|don't|dont)\s+(?:ask|check\s+in\s+with|wait\s+(?:on|for))\s+me\b`,
    ].join('|') +
    String.raw`)(?![^.!\n]*\?)`,
  'i',
);

// Removes text the writer is quoting or pasting rather than saying.
function withoutQuotedText(text) {
  return stripCodeBlocks(text)
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^\s*>.*$/gm, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    .replace(/“[^”\n]*”/g, ' ');
}

const INJECTED_CONTINUATION_RE = /^(?:Stop hook feedback:\s*\n)?continue\s*\n+\[autonomous-work-hook\]\s+Stalled turn detected\b/;
const AGY_INJECTED_CONTINUATION_RE = /(?:^|Stop hook blocked termination:\s*)continue\s*\n+\[autonomous-work-hook\]\s+Stalled turn detected\b/;

const USER_STOP_DIRECTIVE_RE = new RegExp(
  [
    String.raw`^\s*\/?(?:stop|pause|cancel|abort|quit|exit|wait|hold\s+on)[.!]?\s*$`,
    String.raw`\b(?:stop|pause|cancel)\s+(?:autonomous|working|here|now|execution|the\s+task)\b`,
    String.raw`\b(?:do\s+not|don't)\s+continue(?:\s+autonomously)?\b`,
    String.raw`(?<!\b(?:do\s+not|don't|dont)\s+)\bwait\s+for\s+(?:me|my\s+(?:approval|input|confirmation|go-ahead))\b`,
    String.raw`\b(?:not|never|don't|dont|do\s+not)\s+(?:(?:work|run|proceed|continue)\s+)?autonomously\b`,
  ].join('|'),
  'i',
);

const PROVIDER_LIMIT_RE = /(?:⚠[^\n]*quota\s+reached|\b(?:quota\s+exceeded|insufficient_quota|usage\s+limit\s+exceeded|rate\s+limit\s+exceeded|out\s+of\s+credits|credit\s+balance\s+is\s+too\s+low|billing\s+hard\s+limit)\b)/i;

const CONCRETE_BLOCKER_RE = new RegExp(
  [
    String.raw`(?:^|\n)\s*(?:[-*]\s*)?\*{0,2}(?:blocked|blocker|blocking\s+issue|status\s*:\s*blocked)\*{0,2}\s*:`,
    String.raw`\bunblock\s+condition\b`,
    String.raw`\bcannot\s+(?:proceed|continue|complete)\s+(?:without|until|because)\b`,
    String.raw`\bblocked\s+(?:on|by|pending)\s+(?:missing|unavailable|required|human|user|maintainer|external|interactive|manual|enforced)\b`,
    String.raw`\bawaiting\s+(?:maintainer|upstream|human|external)\s+(?:review|approval|merge|credentials?|access)\b`,
    String.raw`\brequires?\s+(?:an?\s+)?(?:interactive\s+login|manual\s+approval|enforced\s+approval|unavailable\s+credentials?|user-only\s+credentials?|physical\s+access)\b`,
  ].join('|'),
  'i',
);

const LIVE_WATCHER_RE = new RegExp(
  [
    String.raw`\b(?:live\s+watcher|background\s+(?:watcher|task|job|monitor|command|process|shell)|armed\s+watcher|repo-watch-(?:prs|runs))\b`,
    String.raw`\bwatcher\b[^\n]{0,80}\b(?:running|active|armed|wake|wakes|monitoring)\b`,
    String.raw`\b(?:will\s+wake|wakes?)\s+(?:me|this\s+(?:session|turn))\b`,
    // "Subscription `327b4ea0…` is live", "the two watches are still armed".
    String.raw`\b(?:subscriptions?|watch(?:es|ers?)?|monitors?|listeners?)\b[^\n]{0,120}?\b(?:is|are|stays?|remains?)\s+(?:both\s+|still\s+)*(?:live|active|armed|running)\b`,
    String.raw`\bwaiting\s+(?:on|for)\s+[^\n]{0,40}\bsubscriptions?\b(?!\s+to\b)`,
    String.raw`\bwatching\s+[^\n]{0,80}\b(?:pid|task[_\s-]?id|task-\d+|run[_\s-]?id)\b`,
    String.raw`\bwaiting\s+(?:on|for)\s+[^\n]{0,80}\b(?:watchers?|task[_\s-]?\d+|task_id|background\s+(?:task|job|command)|subagent|ci|checks?|auto-merge)\b`,
    // An LCARS event subscription types a notice into the idle session, so it
    // wakes the session like a background watcher does.
    String.raw`\bVERDICT\s+SUBSCRIBED\b`,
    String.raw`\bsubscribed\b[^\n]{0,80}\b(?:github|lcars|outline):[a-z]+:`,
    String.raw`\bI(?:['’]ve|\s+have)\s+(?:now\s+|also\s+)?subscribed\s+to\s+[^\n]{0,60}#\d+`,
    String.raw`\bI(?:['’]m|\s+am|\s+remain)\s+(?:still\s+|now\s+|also\s+)?subscribed\b`,
    String.raw`\bsubscriptions?\b[^\n]{0,80}\bnotif(?:y|ies)\s+(?:me|this\s+session)\b`,
    // An identified handle: "Monitor `btvuglsvs` watches ...".
    '\\b(?:monitor|watcher|subscription)\\s+`[^`\\n]+`\\s+(?:(?:still|now|keeps)\\s+)?(?:watch(?:es|ing)|covers|live)\\b',
  ].join('|'),
  'i',
);

// A watcher that was refused, ended or never created wakes nothing. The
// negation has to be about the watcher itself: "the PR is not merged" beside a
// live subscription is an ordinary wait. Another session's watcher does not
// wake this one.
const DEAD_WATCHER_RE = new RegExp(
  [
    String.raw`\b(?:not|never|no\s+longer|\w+n['’]t|cannot|failed\s+to|unable\s+to)\s+(?:\w+\s+){0,2}(?:subscrib|watch|wake)`,
    String.raw`\b(?:no|none|nothing|neither|without)\b(?:\s+(?!(?:and|but|while|until|because)\b)[\w-]+){0,3}\s+(?:subscriptions?|watch(?:es|ers?)?|monitors?|listeners?|wakes?|wake)\b`,
    String.raw`\b(?:subscri(?:bed|ptions?|be|bing)|watch(?:es|ers?)?|monitors?|listeners?)(?:\s+(?!(?:is|are|live|active|armed|running|and|but|while|until|because)\b)\S*[^\s,;:]){0,3}?\s+(?:(?:is|are|was|were)\s+(?:not|no\s+longer)|(?:isn|aren|wasn)['’]t|failed|refused|unavailable|expired|(?:has|have)\s+ended)\b`,
    String.raw`\b(?:(?:another|other|different)\s+(?:session|agent|worker)(?:s|['’]s|s['’])?|(?:worker|agent|reviewer|coordinator|parent|peer|sibling)s?['’]s?)\s+(?:(?!(?:and|but|while|my|I)\b)\w+\s+){0,3}(?:subscri|watch|monitor|listener)`,
    String.raw`\b(?:subscriptions?|watch(?:es|ers?)?|monitors?|listeners?)(?:\s+(?!(?:while|and|but|until|because|so)\b)\S*[^\s,;:]){0,3}?(?:\s+(?:in|for)|,?\s+(?:(?:and|but|though|although)\s+(?:it\s+)?)?(?:is\s+)?(?:belongs?\s+to|owned\s+by|wakes?(?:\s+only)?|only\s+wakes))\s+(?:another|the\s+other|a\s+different)\s+(?:session|agent|worker)\b`,
  ].join('|'),
  'i',
);

const ANNOUNCED_NEXT_STEP_RE = new RegExp(
  [
    String.raw`(?:^|\n)\s*(?:[-*\d.)]+\s*)?\*{0,2}next(?:\s+(?:step|action|up))?\*{0,2}\s*:\s*(?!(?:when|once|after)\b)(?:i\s+will|i'll|we\s+will|run|check|verify|update|fix|test|commit|push|open|merge|clean|inspect|implement|deploy|retry|address|resolve)\b`,
    String.raw`\b(?:next,?\s+i\s+(?:will|am\s+going\s+to)|next\s+i'll|now\s+i\s+(?:will|am\s+going\s+to)|now\s+i'll|i\s+will\s+now|i'll\s+now|let\s+me\s+now|now\s+let's|proceeding\s+to|moving\s+on\s+to)\s+[a-z]`,
  ].join('|'),
  'i',
);

const OPTIONAL_HANDOFF_RE = new RegExp(
  [
    String.raw`\b(?:want|would\s+you\s+like)\s+me\s+to\b`,
    String.raw`\b(?:should|shall)\s+i\s+(?:proceed|continue|go\s+ahead|run|merge|push|commit|update|fix|implement|clean\s+up|open|create|apply|delete)\b`,
    String.raw`\bdo\s+you\s+want\s+(?:me\s+to|to\s+proceed|to\s+continue)\b`,
    String.raw`\blet\s+me\s+know\s+if\s+you(?:'d\s+like|\s+want|\s+prefer)\b`,
    String.raw`\bready\s+(?:for\s+me\s+)?to\s+(?:proceed|continue|merge|push|ship)\s*\?`,
    // "There's nothing left for you to do" reports completion.
    String.raw`(?<!\b(?:nothing|none|no\s+\w+)\s+(?:is\s+|are\s+)?)\bleft\s+for\s+you\b`,
    String.raw`\b(?:your\s+call|needs\s+your\s+decision|next\s+action\s+for\s+you|still\s+yours\s+to\s+decide)\b`,
  ].join('|'),
  'i',
);

// A turn that loads the skill and only acknowledges the load ("Loaded
// autonomous-work.", "It now applies ...") has done none of the work the load
// asked for. Loading the skill is an instruction to act, not to confirm.
const SKILL_LOAD_ACK_RE = /\b(?:loaded|loading|now\s+(?:applies|active|in\s+effect)|is\s+(?:now\s+)?(?:active|in\s+effect)|governs|will\s+apply)\b/i;
const SKILL_LOAD_ACK_MAX_CHARS = 600;

const UNFINISHED_SECTION_RE = /(?:^|\n)\s*(?:#{1,4}\s*|\*{1,2})(?:in\s+progress|remaining(?:\s+(?:work|steps|items|tasks))?|still\s+to\s+do|pending\s+(?:work|steps|actions)|todo)(?:\*{1,2})?\s*:?\s*\n+\s*(?:[-*\d.)]+\s+)(?!none\b|nothing\b|n\/a\b)/i;
const UNCHECKED_BOX_RE = /(?:^|\n)\s*[-*]\s+\[\s\]\s+\S/;
const STEP_PROGRESS_RE = /\bsteps?\s+(?:\d+\s*[-–—]\s*)?(\d+)\s+of\s+(\d+)\b/gi;
const ALL_STEPS_COMPLETE_RE = /\b(?:all\s+(\d+)\s+steps?|steps?\s+1\s*[-–—]\s*(\d+)(?:\s+of\s+\2)?)\s+(?:are\s+)?(?:complete|completed|done|finished|verified)\b/i;

function readJsonlLines(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    return readFileSync(filePath, 'utf8').split('\n');
  } catch {
    return [];
  }
}

function isSkillName(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().replace(/^[/$]/, '');
  return trimmed === 'autonomous-work' || trimmed.endsWith(':autonomous-work');
}

function isSkillReadCall(toolName, rawArgs) {
  const tool = String(toolName ?? '').trim();
  if (!tool || SKILL_WRITE_TOOL_RE.test(tool)) return false;

  if (/^(?:skill|use_skill|activate_skill)$/i.test(tool)) {
    if (typeof rawArgs === 'string') return isSkillName(rawArgs);
    if (rawArgs && typeof rawArgs === 'object') {
      return isSkillName(rawArgs.skill ?? rawArgs.name ?? rawArgs.skill_name);
    }
  }

  let candidate = '';
  if (typeof rawArgs === 'string') {
    candidate = rawArgs;
  } else if (rawArgs && typeof rawArgs === 'object') {
    const commandValue = rawArgs.command ?? rawArgs.CommandLine ?? rawArgs.cmd;
    if (Array.isArray(commandValue)) {
      candidate = commandValue.join(' ');
    } else if (typeof commandValue === 'string') {
      candidate = commandValue;
    } else {
      for (const key of ['file_path', 'filePath', 'path', 'Path', 'AbsolutePath', 'target_file']) {
        if (typeof rawArgs[key] === 'string') {
          candidate = rawArgs[key];
          break;
        }
      }
    }
  }

  if (!candidate || !SKILL_PATH_RE.test(candidate)) return false;
  if (/^(?:bash|sh|exec|exec_command|run_command|shell)$/i.test(tool) && SKILL_WRITE_CMD_RE.test(candidate)) {
    return false;
  }
  return true;
}

function classifyUserText(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text) return null;
  if (INJECTED_CONTINUATION_RE.test(text)) {
    return { kind: 'continuation', text };
  }
  return {
    kind: 'user',
    text,
    activatesSkill: SLASH_OR_DOLLAR_SKILL_RE.test(text) || CODEX_SKILL_BLOCK_RE.test(text),
  };
}

export function parseClaudeTranscript(transcriptPath) {
  const events = [];
  for (const rawLine of readJsonlLines(transcriptPath)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    if (parsed.isSidechain === true || parsed.isCompactSummary === true) continue;

    const content = parsed.message?.content;
    if (parsed.type === 'user') {
      if (parsed.isMeta === true) {
        const metaText = typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
            : '';
        if (SKILL_BODY_SIGNATURE_RE.test(metaText)) {
          events.push({ kind: 'skill', name: 'autonomous-work' });
        }
        // Claude records a Stop-hook block as an isMeta "Stop hook feedback"
        // message; it is our own continuation, not a real user turn.
        if (INJECTED_CONTINUATION_RE.test(metaText.trim())) {
          events.push({ kind: 'continuation', text: metaText.trim() });
        }
        continue;
      }

      const texts = [];
      let sawToolResult = false;
      if (typeof content === 'string') {
        texts.push(content);
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'text' && typeof block.text === 'string') {
            texts.push(block.text);
          } else if (block.type === 'tool_result') {
            sawToolResult = true;
            // Claude delivers a loaded skill's body as an isMeta message. A
            // tool result that merely contains SKILL.md (cat, grep, Read while
            // inspecting or debugging the skill) is not an activation.
          }
        }
      }
      if (sawToolResult) {
        events.push({ kind: 'activity' });
      }

      const classified = classifyUserText(texts.join('\n'));
      if (classified) {
        if (classified.activatesSkill) events.push({ kind: 'skill', name: 'autonomous-work' });
        events.push({ kind: classified.kind, text: classified.text });
      }
    } else if (parsed.type === 'assistant' && Array.isArray(content)) {
      const texts = [];
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          texts.push(block.text.trim());
        } else if (block.type === 'tool_use') {
          if (texts.length > 0) {
            events.push({ kind: 'assistant', text: texts.join('\n') });
            texts.length = 0;
          }
          // Claude activates skills only through its Skill tool. Reading the
          // skill's files with Bash or Read is inspection, not activation.
          if (isClaudeSkillToolCall(block.name, block.input)) {
            events.push({ kind: 'skill', name: 'autonomous-work' });
          }
          events.push({ kind: 'activity' });
        }
      }
      if (texts.length > 0) {
        events.push({ kind: 'assistant', text: texts.join('\n') });
      }
    }
  }
  return events;
}

function isClaudeSkillToolCall(toolName, input) {
  if (String(toolName ?? '').trim() !== 'Skill') return false;
  return Boolean(input && typeof input === 'object' && isSkillName(input.skill));
}

const CODEX_STARTUP_KINDS = new Set([
  'agents_md.instructions',
  'environments.instructions',
  'environments.environment_context',
  'plugins.recommendations',
  'plugins.usage_instructions',
]);

function isCodexStartupText(text) {
  const s = text.trim();
  if (/^#\s*AGENTS\.md instructions(?: for [^\n]*)?\n/.test(s)) {
    return s.includes('<INSTRUCTIONS>') && s.includes('</INSTRUCTIONS>');
  }
  return /^<(?:recommended_plugins|environment_context)>[\s\S]*<\/(?:recommended_plugins|environment_context)>$/.test(s);
}

function extractCodexContentText(content, passthroughKinds) {
  if (!Array.isArray(content)) return '';
  if (
    Array.isArray(passthroughKinds) &&
    passthroughKinds.length === content.length &&
    passthroughKinds.every((k) => typeof k === 'string')
  ) {
    return content
      .filter((_, idx) => !CODEX_STARTUP_KINDS.has(passthroughKinds[idx]))
      .filter((item) => item && typeof item.text === 'string')
      .map((item) => item.text)
      .join('\n');
  }
  return content
    .filter((item) => item && typeof item.text === 'string' && !isCodexStartupText(item.text))
    .map((item) => item.text)
    .join('\n');
}

export function parseCodexTranscript(transcriptPath) {
  const rawObjects = [];
  for (const rawLine of readJsonlLines(transcriptPath)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') rawObjects.push(parsed);
    } catch {
      continue;
    }
  }

  const hasUserEvents = rawObjects.some(
    (line) => line.type === 'event_msg' && line.payload?.type === 'item_completed' && line.payload.item?.type === 'UserMessage',
  );
  const hasAssistantEvents = rawObjects.some((line) => {
    if (line.type !== 'event_msg' || line.payload?.type !== 'item_completed') return false;
    const item = line.payload.item;
    if (item?.type !== 'AgentMessage') return false;
    return (typeof item.text === 'string' && item.text.trim().length > 0) ||
      extractCodexContentText(item.content).trim().length > 0;
  });

  const events = [];
  for (const line of rawObjects) {
    if (line.type === 'event_msg' && line.payload?.type === 'item_completed') {
      const item = line.payload.item ?? {};
      if (item.type === 'UserMessage') {
        const text = extractCodexContentText(item.content);
        const classified = classifyUserText(text);
        if (classified) {
          if (classified.activatesSkill) events.push({ kind: 'skill', name: 'autonomous-work' });
          events.push({ kind: classified.kind, text: classified.text });
        }
      } else if (item.type === 'McpToolCall') {
        let args = item.arguments;
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch { /* keep raw */ }
        }
        if (isSkillReadCall(item.tool, args)) {
          events.push({ kind: 'skill', name: 'autonomous-work' });
        }
        if (hasAssistantEvents) events.push({ kind: 'activity' });
      } else if (item.type === 'CommandExecution') {
        if (isSkillReadCall('exec_command', { command: item.command })) {
          events.push({ kind: 'skill', name: 'autonomous-work' });
        }
        if (hasAssistantEvents) events.push({ kind: 'activity' });
      } else if (item.type === 'FileChange' || item.type === 'WebSearch') {
        if (hasAssistantEvents) events.push({ kind: 'activity' });
      } else if (item.type === 'AgentMessage') {
        const agentText = (typeof item.text === 'string' ? item.text : extractCodexContentText(item.content)).trim();
        if (agentText) events.push({ kind: 'assistant', text: agentText });
      }
      continue;
    }

    if (line.type !== 'response_item' || !line.payload || typeof line.payload !== 'object') continue;
    const p = line.payload;
    if (p.type === 'message') {
      if (p.role === 'assistant' && !hasAssistantEvents) {
        if (p.channel === 'analysis' || p.channel === 'reasoning' || p.phase === 'analysis' || p.phase === 'reasoning') {
          continue;
        }
        const text = extractCodexContentText(p.content).trim();
        if (text) events.push({ kind: 'assistant', text });
      } else if (p.role === 'user' && !hasUserEvents) {
        const text = extractCodexContentText(
          p.content,
          p.internal_chat_message_metadata_passthrough?.content_item_kinds,
        );
        const classified = classifyUserText(text);
        if (classified) {
          if (classified.activatesSkill) events.push({ kind: 'skill', name: 'autonomous-work' });
          events.push({ kind: classified.kind, text: classified.text });
        }
      }
    } else if ((p.type === 'function_call' || p.type === 'custom_tool_call') && typeof p.name === 'string') {
      const rawInput = p.type === 'function_call' ? p.arguments : p.input;
      let parsedInput = rawInput;
      if (typeof rawInput === 'string') {
        try { parsedInput = JSON.parse(rawInput); } catch { /* keep raw string */ }
      }
      if (isSkillReadCall(p.name, parsedInput)) {
        events.push({ kind: 'skill', name: 'autonomous-work' });
      }
      if (!hasAssistantEvents) events.push({ kind: 'activity' });
    } else if ((p.type === 'function_call_output' || p.type === 'custom_tool_call_output') && typeof p.output === 'string') {
      if (SKILL_BODY_SIGNATURE_RE.test(p.output)) {
        events.push({ kind: 'skill', name: 'autonomous-work' });
      }
      if (!hasAssistantEvents) events.push({ kind: 'activity' });
    }
  }
  return events;
}

function resolveAntigravityTranscriptPath(transcriptPath) {
  if (!transcriptPath) return transcriptPath;
  if (transcriptPath.endsWith('/transcript.jsonl') || transcriptPath.endsWith('\\transcript.jsonl')) {
    const fullCandidate = join(dirname(transcriptPath), 'transcript_full.jsonl');
    if (existsSync(fullCandidate)) return fullCandidate;
  }
  return transcriptPath;
}

function unwrapAntigravityUserText(raw) {
  const match = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(raw);
  if (match) return match[1].trim();
  // Exclude system prompt envelopes when <USER_REQUEST> is absent.
  if (raw.includes('<identity>') && raw.includes('</skills>')) return '';
  return raw.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').trim();
}

export function parseAntigravityTranscript(transcriptPath) {
  const resolvedPath = resolveAntigravityTranscriptPath(transcriptPath);
  const events = [];
  for (const rawLine of readJsonlLines(resolvedPath)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let step;
    try {
      step = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!step || typeof step !== 'object') continue;

    const kind = step.type ?? step.role ?? step.message?.role;
    const rawContent = String(step.content ?? step.text ?? step.message?.content ?? '');

    if (kind === 'USER_INPUT' || kind === 'user') {
      const clean = unwrapAntigravityUserText(rawContent);
      const classified = classifyUserText(clean);
      const metadataActivates = AGY_SKILL_INVOCATION_RE.test(rawContent);
      if (classified) {
        if (classified.activatesSkill || metadataActivates) {
          events.push({ kind: 'skill', name: 'autonomous-work' });
        }
        events.push({ kind: classified.kind, text: classified.text });
      } else if (metadataActivates) {
        events.push({ kind: 'skill', name: 'autonomous-work' });
      }
      continue;
    }

    if (kind === 'PLANNER_RESPONSE' || kind === 'assistant' || kind === 'model') {
      const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      for (const call of toolCalls) {
        if (!call || typeof call !== 'object') continue;
        const args = call.arguments ?? call.args ?? call.input;
        let parsedArgs = args;
        if (typeof args === 'string') {
          try { parsedArgs = JSON.parse(args); } catch { /* keep raw */ }
        }
        if (isSkillReadCall(call.name, parsedArgs)) {
          events.push({ kind: 'skill', name: 'autonomous-work' });
        }
      }
      if (toolCalls.length > 0) {
        events.push({ kind: 'activity' });
      }
      if (rawContent.trim()) {
        events.push({ kind: 'assistant', text: rawContent.trim() });
      }
      continue;
    }

    if (AGY_INJECTED_CONTINUATION_RE.test(rawContent.trim())) {
      events.push({ kind: 'continuation', text: rawContent.trim() });
      continue;
    }

    if (kind === 'GENERIC' || kind === 'TOOL_RESPONSE' || kind === 'SYSTEM_MESSAGE') {
      events.push({ kind: 'activity' });
    }
  }
  return events;
}

export function parseOpenCodeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const events = [];
  for (const entry of messages) {
    if (!entry || typeof entry !== 'object') continue;
    const role = entry.info?.role ?? entry.role;
    const parts = Array.isArray(entry.parts) ? entry.parts : [];

    if (role === 'user') {
      const textParts = parts.filter((part) => part?.type === 'text' && typeof part.text === 'string');
      const continuationPart = textParts.find((part) =>
        INJECTED_CONTINUATION_RE.test(part.text.replace(SYNTHETIC_PLUGIN_BLOCK_RE, '').trim()),
      );
      if (continuationPart) {
        events.push({ kind: 'continuation', text: continuationPart.text.trim() });
        continue;
      }

      const commandActivates =
        isSkillName(entry.info?.command ?? entry.command) ||
        textParts.some((part) => SKILL_BODY_SIGNATURE_RE.test(part.text) || OPENCODE_SKILL_CONTENT_RE.test(part.text));

      const nonSynthetic = textParts.filter((part) => !part.synthetic);
      const selectedParts = nonSynthetic.length > 0 ? nonSynthetic : textParts;
      const cleanedText = selectedParts
        .map((part) => part.text.replace(SYNTHETIC_PLUGIN_BLOCK_RE, '').trim())
        .filter(Boolean)
        .join('\n');

      const classified = classifyUserText(cleanedText);
      if (classified) {
        if (classified.activatesSkill || commandActivates) {
          events.push({ kind: 'skill', name: 'autonomous-work' });
        }
        events.push({ kind: classified.kind, text: classified.text });
      } else if (commandActivates) {
        events.push({ kind: 'skill', name: 'autonomous-work' });
      }
    } else if (role === 'assistant') {
      const texts = [];
      for (const part of parts) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
          texts.push(part.text.trim());
        } else if (part.type === 'tool') {
          if (texts.length > 0) {
            events.push({ kind: 'assistant', text: texts.join('\n') });
            texts.length = 0;
          }
          const toolName = part.tool ?? part.name;
          const toolInput = part.state?.input ?? part.input ?? part.args;
          // Like Claude, OpenCode activates skills through its skill tool;
          // reading SKILL.md or printing it is inspection, not activation.
          if (/^skill$/i.test(String(toolName ?? '').trim()) && isSkillReadCall(toolName, toolInput)) {
            events.push({ kind: 'skill', name: 'autonomous-work' });
          }
          events.push({ kind: 'activity' });
        }
      }
      if (texts.length > 0) {
        events.push({ kind: 'assistant', text: texts.join('\n') });
      }
    }
  }
  return events;
}

function tailWindow(text, maxChars = 900) {
  const normalized = text.trim();
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(normalized.length - maxChars);
}

function hasIncompleteStepRatio(text) {
  STEP_PROGRESS_RE.lastIndex = 0;
  let match;
  let latest = null;
  let maxCompleted = 0;
  while ((match = STEP_PROGRESS_RE.exec(text)) !== null) {
    const current = Number.parseInt(match[1], 10);
    const total = Number.parseInt(match[2], 10);
    if (Number.isFinite(current) && Number.isFinite(total) && total > 0) {
      latest = { current, total };
      if (current >= total) maxCompleted = Math.max(maxCompleted, total);
    }
  }
  if (!latest) return false;
  if (latest.current >= latest.total || maxCompleted >= latest.total) return false;
  const allMatch = ALL_STEPS_COMPLETE_RE.exec(text);
  if (allMatch) {
    const completedTotal = Number.parseInt(allMatch[1] ?? allMatch[2], 10);
    if (completedTotal >= latest.total) return false;
  }
  return true;
}

function stripCodeBlocks(text) {
  return text.replace(/```[\s\S]*?```/g, '').replace(/~~~[\s\S]*?~~~/g, '');
}

export function isSkillLoadAcknowledgement(assistantText) {
  const prose = stripCodeBlocks(String(assistantText ?? '')).trim();
  return prose.length > 0
    && prose.length <= SKILL_LOAD_ACK_MAX_CHARS
    && /\bautonomous[-\s]work\b/i.test(prose)
    && SKILL_LOAD_ACK_RE.test(prose);
}

export function classifyAssistantStop(assistantText) {
  const raw = String(assistantText ?? '').trim();
  if (!raw) {
    return { stalled: true, reason: 'empty-turn' };
  }

  if (PROVIDER_LIMIT_RE.test(raw)) {
    return { stalled: false, reason: 'provider-limit' };
  }

  const prose = stripCodeBlocks(raw).trim();
  if (!prose) {
    return { stalled: true, reason: 'code-only-turn' };
  }

  const closing = tailWindow(prose);
  // Quoting a handoff phrase, as when discussing this hook, is not a handoff.
  const hasOptionalHandoff = OPTIONAL_HANDOFF_RE.test(tailWindow(withoutQuotedText(prose)));
  const hasConcreteBlocker = CONCRETE_BLOCKER_RE.test(prose);
  // Only affirmative claims count as a wakeup, judged one sentence at a time so
  // that unrelated news on the same line cannot hide a live watcher.
  const watcherProse = prose
    .split('\n')
    .map((line) => line
      .split(/(?<=[.!?])\s+/)
      .filter((sentence) => !DEAD_WATCHER_RE.test(sentence))
      .join(' '))
    .join('\n');
  const hasLiveWatcher = LIVE_WATCHER_RE.test(watcherProse);
  const nonEmptyLines = prose.split('\n').map((line) => line.trim()).filter(Boolean);
  const lastLine = nonEmptyLines.at(-1) ?? '';

  if (hasLiveWatcher && !hasOptionalHandoff && !lastLine.endsWith('?')) {
    return { stalled: false, reason: 'waiting-on-live-watcher' };
  }

  if (ANNOUNCED_NEXT_STEP_RE.test(closing)) {
    return { stalled: true, reason: 'announced-next-step' };
  }

  if (hasOptionalHandoff && !hasConcreteBlocker) {
    return { stalled: true, reason: 'optional-question-or-handoff' };
  }

  if (lastLine.endsWith('?') && !hasConcreteBlocker) {
    return { stalled: true, reason: 'trailing-question' };
  }

  if (!hasConcreteBlocker) {
    if (hasIncompleteStepRatio(prose)) {
      return { stalled: true, reason: 'unfinished-step-progress' };
    }
    if (UNCHECKED_BOX_RE.test(prose) || UNFINISHED_SECTION_RE.test(prose)) {
      return { stalled: true, reason: 'unfinished-progress' };
    }
  }

  if (hasConcreteBlocker) {
    return { stalled: false, reason: 'concrete-blocker' };
  }

  return { stalled: false, reason: 'completed' };
}

function defaultStateDir(env = process.env) {
  if (env.REPO_AUTONOMOUS_STATE_DIR) return env.REPO_AUTONOMOUS_STATE_DIR;
  const base = env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, 'repo-tools', 'autonomous-work-hook');
}

function stateFilePath(stateDir, harness, sessionId) {
  const digest = createHash('sha256').update(`${harness}:${sessionId}`).digest('hex').slice(0, 32);
  return join(stateDir, `${harness}-${digest}.json`);
}

function readSessionState(stateDir, harness, sessionId) {
  if (!sessionId) return null;
  const file = stateFilePath(stateDir, harness, sessionId);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeSessionState(stateDir, harness, sessionId, data) {
  if (!sessionId) return;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const file = stateFilePath(stateDir, harness, sessionId);
    const tmp = `${file}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch {
    // State persistence is a safety belt; never fail the host session on I/O errors.
  }
}

export function buildContinuationMessage(reason, continuationNumber) {
  return [
    'continue',
    '',
    `${HOOK_MARKER} Stalled turn detected (${reason}; continuation ${continuationNumber}). ` +
      'Autonomy was granted via autonomous-work: execute the next authorized in-scope step now instead of stopping on an announced action, partial status update, or optional question. ' +
      (reason === 'skill-load-acknowledged'
        ? 'Loading the skill was the instruction to act, not to confirm the load: resume the conversation\'s task now, and if it ended in findings or recommendations, carry them out through the repository\'s delivery workflow. '
        : '') +
      'Stop only when the requested outcome is verified complete, a live watcher will wake this session, or every remaining action has an exact blocker and unblock condition. ' +
      'If one of those already holds, do not redo work: name the watcher that wakes this session, or write "Blocked:" with the operation, its owner and the unblock condition.',
  ].join('\n');
}

export function evaluateConversation({
  harness,
  sessionId,
  events,
  lastAssistantMessage,
  autonomousGrantedHint = false,
  continuationActiveHint = false,
  stateDir,
}) {
  let skillIndex = -1;
  for (let i = 0; i < events.length; i += 1) {
    if (events[i].kind === 'skill' && events[i].name === 'autonomous-work') {
      skillIndex = i;
    }
  }

  if (skillIndex === -1 && !autonomousGrantedHint) {
    return { shouldContinue: false, reason: 'autonomy-not-granted' };
  }

  let lastRealUserIndex = -1;
  let lastRealUserText = '';
  for (let i = 0; i < events.length; i += 1) {
    if (events[i].kind === 'user') {
      lastRealUserIndex = i;
      lastRealUserText = events[i].text;
    }
  }

  if (lastRealUserIndex > skillIndex && USER_STOP_DIRECTIVE_RE.test(lastRealUserText)) {
    return { shouldContinue: false, reason: 'user-revoked-autonomy' };
  }

  let transcriptContinuations = 0;
  for (let i = Math.max(0, lastRealUserIndex + 1); i < events.length; i += 1) {
    if (events[i].kind === 'continuation') {
      transcriptContinuations += 1;
    }
  }

  const userFingerprint = createHash('sha256')
    .update(`${lastRealUserIndex}:${lastRealUserText}`)
    .digest('hex')
    .slice(0, 16);

  const saved = stateDir && sessionId ? readSessionState(stateDir, harness, sessionId) : null;
  const savedContinuations = saved?.userFingerprint === userFingerprint && Number.isInteger(saved.continuations)
    ? saved.continuations
    : 0;

  const priorContinuations = Math.max(
    transcriptContinuations,
    savedContinuations,
    continuationActiveHint ? 1 : 0,
  );

  let effectiveAssistantText = typeof lastAssistantMessage === 'string' && lastAssistantMessage.trim()
    ? lastAssistantMessage.trim()
    : '';
  if (!effectiveAssistantText) {
    const turnBoundary = Math.max(
      lastRealUserIndex,
      events.findLastIndex((ev) => ev.kind === 'continuation'),
    );
    let stopBoundary = turnBoundary;
    for (let i = turnBoundary + 1; i < events.length; i += 1) {
      if (events[i].kind === 'activity') {
        stopBoundary = i;
      }
    }
    const assistantChunks = [];
    for (let i = stopBoundary + 1; i < events.length; i += 1) {
      if (events[i].kind === 'assistant') assistantChunks.push(events[i].text);
    }
    effectiveAssistantText = assistantChunks.join('\n').trim();
  }

  let classification = classifyAssistantStop(effectiveAssistantText);
  if (
    !classification.stalled
    && classification.reason === 'completed'
    && skillIndex > lastRealUserIndex
    && isSkillLoadAcknowledgement(effectiveAssistantText)
  ) {
    classification = { stalled: true, reason: 'skill-load-acknowledged' };
  }
  if (!classification.stalled) {
    return { shouldContinue: false, reason: classification.reason, continuations: priorContinuations };
  }

  // Circuit breaker: count consecutive stalled turns that ran no tools.
  const turnStart = Math.max(lastRealUserIndex, events.findLastIndex((ev) => ev.kind === 'continuation'));
  const turnHadActivity = events.slice(turnStart + 1).some((ev) => ev.kind === 'activity');
  let transcriptIdle = 0;
  if (!turnHadActivity) {
    transcriptIdle = 1;
    for (let i = turnStart; i > lastRealUserIndex && events[i]?.kind === 'continuation'; ) {
      const prevStart = Math.max(lastRealUserIndex, events.slice(0, i).findLastIndex((ev) => ev.kind === 'continuation'));
      if (events.slice(prevStart + 1, i).some((ev) => ev.kind === 'activity')) break;
      transcriptIdle += 1;
      i = prevStart;
    }
  }
  const savedIdle = saved?.userFingerprint === userFingerprint && Number.isInteger(saved.idleContinuations)
    ? saved.idleContinuations
    : 0;
  const idleContinuations = turnHadActivity ? 0 : Math.max(transcriptIdle, savedIdle + 1);
  if (idleContinuations > MAX_IDLE_CONTINUATIONS) {
    return { shouldContinue: false, reason: 'no-progress', continuations: priorContinuations };
  }

  const nextContinuation = priorContinuations + 1;
  if (stateDir && sessionId) {
    writeSessionState(stateDir, harness, sessionId, {
      userFingerprint,
      continuations: nextContinuation,
      idleContinuations,
      updatedAt: new Date().toISOString(),
    });
  }

  const message = buildContinuationMessage(classification.reason, nextContinuation);
  const systemMessage = `${HOOK_MARKER} Resuming stalled autonomous-work session (${classification.reason}, continuation ${nextContinuation}).`;

  return {
    shouldContinue: true,
    reason: classification.reason,
    continuations: nextContinuation,
    message,
    systemMessage,
  };
}

export function isHookDisabled(env = process.env) {
  const flag = String(env.REPO_AUTONOMOUS_WORK_HOOK ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off' || flag === 'no') return true;
  if (env.REPO_SKILL_EVALS_ACTIVE === '1') return true;
  return false;
}

export function detectHarness(payload, harnessHint) {
  const normalizedHint = String(harnessHint ?? '').trim().toLowerCase();
  if (normalizedHint === 'agy' || normalizedHint === 'antigravity') return 'antigravity';
  if (normalizedHint === 'claude' || normalizedHint === 'claude-code') return 'claude';
  if (normalizedHint === 'codex') return 'codex';
  if (normalizedHint === 'opencode') return 'opencode';

  if (payload && typeof payload === 'object') {
    if ('conversationId' in payload || 'hookEventName' in payload || 'workspacePaths' in payload) {
      return 'antigravity';
    }
    if (Array.isArray(payload.messages) && ('sessionID' in payload || 'info' in payload)) {
      return 'opencode';
    }
    if ('turn_id' in payload) return 'codex';
  }
  return 'claude';
}

export function formatHookOutput(harness, decision) {
  if (!decision.shouldContinue) {
    return {};
  }
  if (harness === 'antigravity') {
    return {
      decision: 'continue',
      reason: decision.message,
    };
  }
  if (harness === 'opencode') {
    return {
      decision: 'continue',
      reason: decision.message,
      systemMessage: decision.systemMessage,
    };
  }
  // Claude Code and Codex share the Stop block wire contract.
  return {
    decision: 'block',
    reason: decision.message,
    systemMessage: decision.systemMessage,
  };
}

export function isPlainWordsAutonomyRequest(text) {
  const raw = String(text ?? '').trim();
  return PROSE_AUTONOMY_GRANT_RE.test(withoutQuotedText(raw)) && !USER_STOP_DIRECTIVE_RE.test(raw);
}

// UserPromptSubmit: when the user asks for autonomy in plain words without
// invoking the skill, tell the agent to load autonomous-work. Loading it is
// what arms the Stop hook.
export function runPromptHookPayload(payload, options = {}) {
  const env = options.env ?? process.env;
  if (isHookDisabled(env) || !payload || typeof payload !== 'object') return {};
  if (payload.agent_id || payload.agent_transcript_path) return {};
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
  if (!prompt.trim() || SLASH_OR_DOLLAR_SKILL_RE.test(prompt) || !isPlainWordsAutonomyRequest(prompt)) return {};
  const harness = detectHarness(payload, options.harness);
  const how = harness === 'codex'
    ? 'Load the `autonomous-work` skill now by reading its SKILL.md'
    : 'Load the `repo-tools:autonomous-work` skill now with the Skill tool';
  return {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext:
        `${HOOK_MARKER} The user asked you to work autonomously. ${how}, before any other action, ` +
        'then continue the current task under it.',
    },
  };
}

export function runStopHookPayload(payload, options = {}) {
  const env = options.env ?? process.env;
  const harness = detectHarness(payload, options.harness);
  if (isHookDisabled(env) || !payload || typeof payload !== 'object') {
    return { harness, decision: { shouldContinue: false, reason: 'disabled-or-empty' }, output: {} };
  }

  const stateDir = options.stateDir ?? defaultStateDir(env);

  if (harness === 'antigravity') {
    if (payload.hookEventName && payload.hookEventName !== 'Stop') {
      return { harness, decision: { shouldContinue: false, reason: 'non-stop-event' }, output: {} };
    }
    if (payload.fullyIdle === false) {
      return { harness, decision: { shouldContinue: false, reason: 'background-tasks-active' }, output: {} };
    }
    if (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL') {
      return { harness, decision: { shouldContinue: false, reason: `terminal:${payload.terminationReason}` }, output: {} };
    }

    const events = parseAntigravityTranscript(payload.transcriptPath);
    const decision = evaluateConversation({
      harness,
      sessionId: payload.conversationId,
      events,
      continuationActiveHint: Boolean(payload.continuationActive),
      stateDir,
    });
    return { harness, decision, output: formatHookOutput(harness, decision) };
  }

  if (harness === 'opencode') {
    if (payload.blocked === true || payload.isSubagent === true || payload.info?.parentID) {
      return { harness, decision: { shouldContinue: false, reason: 'blocked-or-subagent' }, output: {} };
    }
    let messages = payload.messages;
    if (!Array.isArray(messages) && typeof payload.transcript_path === 'string' && existsSync(payload.transcript_path)) {
      try {
        const exported = JSON.parse(readFileSync(payload.transcript_path, 'utf8'));
        messages = exported?.messages;
      } catch {
        messages = [];
      }
    }
    const events = parseOpenCodeMessages(messages);
    const decision = evaluateConversation({
      harness,
      sessionId: payload.sessionID ?? payload.session_id ?? payload.info?.id,
      events,
      autonomousGrantedHint: Boolean(payload.autonomousActivated),
      stateDir,
    });
    return { harness, decision, output: formatHookOutput(harness, decision) };
  }

  // Claude Code or Codex
  if (payload.hook_event_name && payload.hook_event_name !== 'Stop') {
    return { harness, decision: { shouldContinue: false, reason: 'non-stop-event' }, output: {} };
  }
  if (payload.agent_id || payload.agent_transcript_path) {
    return { harness, decision: { shouldContinue: false, reason: 'subagent' }, output: {} };
  }

  const events = harness === 'codex'
    ? parseCodexTranscript(payload.transcript_path)
    : parseClaudeTranscript(payload.transcript_path);

  const decision = evaluateConversation({
    harness,
    sessionId: payload.session_id,
    events,
    lastAssistantMessage: payload.last_assistant_message,
    continuationActiveHint: Boolean(payload.stop_hook_active),
    stateDir,
  });

  return { harness, decision, output: formatHookOutput(harness, decision) };
}

function parseCliArgs(argv) {
  let harness;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--harness' && i + 1 < argv.length) {
      harness = argv[++i];
    } else if (arg.startsWith('--harness=')) {
      harness = arg.slice('--harness='.length);
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      throw new Error(`usage: repo-autonomous-work-hook [--harness claude|codex|opencode|antigravity]`);
    }
  }
  return { harness, help: false };
}

export function main(argv = process.argv.slice(2)) {
  let parsedArgs;
  try {
    parsedArgs = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }

  if (parsedArgs.help) {
    process.stdout.write('usage: repo-autonomous-work-hook [--harness claude|codex|opencode|antigravity]\n');
    return 0;
  }

  let rawInput = '';
  try {
    rawInput = readFileSync(0, 'utf8');
  } catch {
    rawInput = '';
  }

  if (!rawInput.trim()) {
    process.stdout.write('{}\n');
    return 0;
  }

  let payload;
  try {
    payload = JSON.parse(rawInput);
  } catch {
    process.stdout.write('{}\n');
    return 0;
  }

  try {
    const output = payload.hook_event_name === 'UserPromptSubmit'
      ? runPromptHookPayload(payload, { harness: parsedArgs.harness })
      : runStopHookPayload(payload, { harness: parsedArgs.harness }).output;
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch {
    process.stdout.write('{}\n');
  }
  return 0;
}

const isDirectExecution = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

// Fail open: a hook that throws must never block the harness it serves.
if (isDirectExecution) {
  try {
    process.exitCode = main();
  } catch {
    process.stdout.write('{}\n');
    process.exitCode = 0;
  }
}
