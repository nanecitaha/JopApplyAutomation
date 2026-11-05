export async function complete({ system, user, config, fetchImpl = fetch }) {
  const host = config.host ?? 'http://localhost:11434';
  let res;
  try {
    res = await fetchImpl(`${host}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        stream: false,
        options: { temperature: 0 },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
  } catch (e) {
    throw new Error(`Could not reach Ollama at ${host}. Is it installed and running? (${e.message})`);
  }
  if (!res.ok) throw new Error(`Ollama request failed: HTTP ${res.status} ${await res.text()}`);
  const text = (await res.json()).message?.content;
  if (!text) throw new Error('Ollama returned no text.');
  return text;
}
