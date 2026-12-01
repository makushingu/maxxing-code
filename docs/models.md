# Models and providers

A model is written `provider/model`: `anthropic/claude-sonnet-4-5`, `openai/gpt-5`, `google/gemini-2.5-pro`,
`openrouter/google/gemma-4-31b-it:free`. Choose it with `--model`, `/model`, the `model` setting or the
`MAXXING_CODE_MODEL` variable. Without any of these, a recent model of the first provider that has a key is used.

```sh
maxxing-code models              # providers that have a key, and every provider known
maxxing-code models openrouter   # the models of one provider: context size, prices
maxxing-code models --refresh    # update the catalog from models.dev
```

## The catalog

The binary embeds a reduced copy of [models.dev](https://models.dev): about 300 providers with, for each model, the
context window, the output limit, the prices and whether it reasons or reads images. It is what makes `/cost` and
`/context` exact. It is never refreshed behind your back: `models --refresh` downloads a new copy into
`~/.maxxing-code/catalog.json`.

A model that is not in the catalog still works (context assumed 128k, cost unknown).

## Four protocols

| Protocol | Providers |
|---|---|
| Anthropic Messages | Anthropic, and gateways that speak it |
| OpenAI Chat Completions | OpenRouter, DeepSeek, Groq, Mistral, xAI, Together, local servers… anything "OpenAI-compatible" |
| OpenAI Responses | OpenAI |
| Gemini | Google |

Subscriptions (ChatGPT, Claude, Copilot logins) are not supported: API keys only.

## Your own endpoint

Declare it in `~/.maxxing-code/settings.json`:

```json
{
  "providers": {
    "local": { "protocol": "openai-chat", "baseURL": "http://localhost:11434/v1" },
    "work": { "protocol": "anthropic", "baseURL": "https://llm.example.com", "apiKeyEnv": "WORK_LLM_KEY", "name": "Work gateway" }
  },
  "model": "local/qwen3-coder"
}
```

`protocol` is one of `openai-chat`, `openai-responses`, `anthropic`, `gemini`. Without `apiKeyEnv`, no key is sent.
The same block can override the `baseURL` of a known provider.

## Costs

Each model call records its tokens (input, cached, cache writes, output, reasoning) in the session file. The cost
is the one the provider reports when it does (OpenRouter), otherwise tokens × catalog prices. `/cost` shows the
session; the status line shows the running total; `--json` and ACP carry it per call.

With Anthropic models the system prompt and the conversation are marked for prompt caching, which makes long
sessions several times cheaper.

## Reasoning effort

`--effort`, `/effort` or the `effort` setting: `none`, `low`, `medium`, `high`, `max`. It is sent to models that
have a reasoning setting and ignored by the others.
