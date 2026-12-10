// A deterministic ACP agent for Onlook's E2E tests. It is not a product: it speaks just
// enough of the protocol to drive the renderer and agent host without a model or a network.
//
// Markers in the prompt choose the behaviour:
//   E2E_PERMISSION  a tool call that parks on session/request_permission
//   E2E_CANCEL      streams ticks until session/cancel
// Any other prompt (including the app's own setup turn) ends at once.
import { appendFileSync, writeFileSync } from 'node:fs';

if (process.env['ACP_FIXTURE_PID_FILE']) appendFileSync(process.env['ACP_FIXTURE_PID_FILE'], `${process.pid}\n`);

const sessionId = 'fixture-session';
let buffer = '';
let nextId = 1;
const permissionWaiters = new Map();
let active = null;

const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const notify = (method, params) => send({ jsonrpc: '2.0', method, params });
const request = (id, method, params) => send({ jsonrpc: '2.0', id, method, params });
const respond = (id, result) => send({ jsonrpc: '2.0', id, result });
const chunk = (text) => notify('session/update', {
  sessionId,
  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
});

function promptText(params) {
  return (params?.prompt ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('\n');
}

async function permissionToolCall() {
  const toolCallId = `fixture-tool-${nextId}`;
  notify('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'Write fixture file',
      kind: 'edit',
      status: 'pending',
      rawInput: { path: 'fixture-edit.txt' },
    },
  });
  const permissionId = `perm-${nextId++}`;
  const answered = new Promise((resolve) => permissionWaiters.set(permissionId, resolve));
  request(permissionId, 'session/request_permission', {
    sessionId,
    toolCall: { toolCallId, title: 'Write fixture file', kind: 'edit', rawInput: { path: 'fixture-edit.txt' } },
    options: [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ],
  });
  const outcome = await answered;
  const selected = outcome?.outcome?.optionId;
  if (selected === 'allow-once') {
    writeFileSync('fixture-edit.txt', 'fixture wrote this\n');
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'completed',
        content: [{ type: 'text', text: 'wrote fixture-edit.txt' }],
      },
    });
    chunk('Permission allowed. ');
  } else {
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'failed',
        content: [{ type: 'text', text: 'permission denied' }],
      },
    });
    chunk('Permission denied. ');
  }
}

async function runPrompt(id, params) {
  const text = promptText(params);
  if (!text.includes('E2E_')) {
    chunk('Fixture ready.');
    respond(id, { stopReason: 'end_turn' });
    return;
  }
  if (text.includes('E2E_IGNORE_CANCEL')) {
    // Never answers and never acknowledges session/cancel: the adapter's 4 s bound must
    // end the turn and retire this child.
    setInterval(() => chunk('ignoring '), 250);
    return;
  }
  chunk('Fixture streaming. ');
  if (text.includes('E2E_PERMISSION')) await permissionToolCall();
  if (text.includes('E2E_CANCEL')) {
    let cancel;
    const cancelled = new Promise((resolve) => { cancel = resolve; });
    active = { cancel };
    const timer = setInterval(() => chunk('tick '), 200);
    await cancelled;
    clearInterval(timer);
    active = null;
    chunk('Fixture cancelled.');
    respond(id, { stopReason: 'cancelled' });
    return;
  }
  chunk('Fixture done.');
  respond(id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
}

const configOptions = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'fixture-model',
    options: [
      { value: 'fixture-model', name: 'Fixture Model' },
      { value: 'fixture-model-2', name: 'Fixture Model 2' },
    ],
  },
  {
    id: 'mode',
    name: 'Session Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'build',
    options: [
      { value: 'build', name: 'Build' },
      { value: 'plan', name: 'Plan' },
    ],
  },
];

process.stdin.setEncoding('utf8');
process.stdin.on('data', (input) => {
  buffer += input;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim() === '') continue;
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      continue;
    }
    if (frame.method === 'initialize') {
      respond(frame.id, {
        protocolVersion: 1,
        agentInfo: { name: 'Fixture ACP', version: '1' },
        agentCapabilities: {
          mcpCapabilities: { http: true },
          sessionCapabilities: { resume: {} },
        },
        authMethods: [],
      });
    } else if (frame.method === 'session/new' || frame.method === 'session/resume') {
      respond(frame.id, { sessionId, configOptions });
    } else if (frame.method === 'session/set_config_option' || frame.method === 'session/set_mode' || frame.method === 'session/set_model') {
      respond(frame.id, {});
    } else if (frame.method === 'session/prompt') {
      void runPrompt(frame.id, frame.params);
    } else if (frame.method === 'session/cancel') {
      active?.cancel();
    } else if (frame.id !== undefined && frame.method === undefined) {
      const waiter = permissionWaiters.get(frame.id);
      if (waiter !== undefined) {
        permissionWaiters.delete(frame.id);
        waiter(frame.result);
      }
    }
  }
});
