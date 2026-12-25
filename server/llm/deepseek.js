// DeepSeek official API client (OpenAI-compatible Chat Completions).
// Checked against api-docs.deepseek.com on 2026-11-08:
//   base URL https://api.deepseek.com, POST /chat/completions, model "deepseek-flash"
//   (served by DeepSeek-V4.1-Flash), tools=[{type:"function",function:{name,description,parameters}}],
//   tool_choice "auto", response choices[0].message.tool_calls[].function.{name,arguments(JSON string)},
//   tool results sent back as {role:"tool", tool_call_id, content}.
// Thinking mode is disabled ({thinking:{type:"disabled"}}) for low voice latency; that also means
// no reasoning_content has to be carried between turns.
export function createDeepSeekLlm({ apiKey, baseUrl = 'https://api.deepseek.com', model = 'deepseek-flash', fetchImpl = fetch, timeoutMs = 30000 }) {
  if (!apiKey) throw new Error('DeepSeek mode needs DEEPSEEK_API_KEY in demo/.env');
  const scrub = (s) => String(s).split(apiKey).join('[redacted]');
  return {
    mode: 'deepseek',
    model,
    async chat({ messages, tools, maxTokens = 700, temperature = 0.3 }) {
      const body = {
        model,
        messages: messages.map(({ role, content, tool_calls, tool_call_id }) => ({
          role, content: content ?? (role === 'assistant' ? null : ''),
          ...(tool_calls ? { tool_calls } : {}), ...(tool_call_id ? { tool_call_id } : {}),
        })),
        thinking: { type: 'disabled' },
        temperature,
        max_tokens: maxTokens,
        stream: false,
      };
      if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
      let res;
      try {
        res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw new Error(scrub(`DeepSeek request failed: ${e.message}`));
      }
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(scrub(`DeepSeek API error ${res.status}: ${t.slice(0, 300)}`));
      }
      return res.json();
    },
  };
}
