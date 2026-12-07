// Cloudflare Worker: serves /api/ask. Static files in ./public are served by Workers Static Assets.
const API = "https://generativelanguage.googleapis.com/v1beta";

let model = null; // cached per isolate; starts from GEMINI_MODEL or the default

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function client(env) {
  const headers = { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY };
  if (!model) model = env.GEMINI_MODEL || "gemini-flash-latest";

  // If the configured model isn't available to this key, pick the newest flash model it can use.
  async function discoverModel() {
    const res = await fetch(`${API}/models?pageSize=200`, { headers });
    if (!res.ok) return null;
    const { models = [] } = await res.json();
    const names = models
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, ""))
      .filter((n) => /flash/.test(n) && !/image|tts|audio|live|thinking|embed/.test(n))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return names[0] || null;
  }

  function generate(prompt) {
    return fetch(`${API}/models/${model}:generateContent`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0 },
      }),
    });
  }

  return async function gemini(prompt) {
    let res = await generate(prompt);
    if (res.status === 404) {
      const found = await discoverModel();
      if (found && found !== model) {
        model = found;
        res = await generate(prompt);
      }
    }
    if (!res.ok) throw new Error(`Gemini error ${res.status} (${model}): ${await res.text()}`);
    const data = await res.json();
    return (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
  };
}

async function ask(request, env) {
  if (request.method !== "POST") return json({ error: "POST only" }, 405);
  if (!env.GEMINI_API_KEY) return json({ error: "GEMINI_API_KEY is not set" }, 500);

  let body = {};
  try {
    body = await request.json();
  } catch {}
  const task = String((body && body.task) || "").trim().slice(0, 300);
  if (!task) return json({ error: "Type something first" }, 400);

  const gemini = client(env);
  try {
    const answer = await gemini(
      `Can AI currently (today) do the following: "${task}"? Respond very simply with exactly "Yes." or "No." and nothing else.`
    );
    if (/^yes/i.test(answer)) return json({ can: true });

    const yearText = await gemini(
      `AI cannot currently do this: "${task}". In what year might AI be able to do it? Respond with only a single four-digit year and nothing else. If AI will probably never be able to do it, respond with only the word "never".`
    );
    const year = /never/i.test(yearText) ? "never" : (yearText.match(/\d{4}/) || ["someday"])[0];
    return json({ can: false, year });
  } catch (err) {
    console.error(err);
    return json({ error: "Couldn't reach Gemini, try again" }, 502);
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/ask") return ask(request, env);
    // Anything that isn't a static file or the API: fall through to assets (404 page / 404).
    return env.ASSETS.fetch(request);
  },
};
